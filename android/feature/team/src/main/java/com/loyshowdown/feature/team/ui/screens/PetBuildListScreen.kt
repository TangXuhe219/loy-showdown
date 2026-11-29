package com.loyshowdown.feature.team.ui.screens

import androidx.compose.foundation.BorderStroke
import com.loyshowdown.core.common.utils.formatIsoTime
import androidx.compose.foundation.background
import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.lazy.rememberLazyListState
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.filled.Add
import androidx.compose.material.icons.filled.Cloud
import androidx.compose.material.icons.filled.CloudDownload
import androidx.compose.material.icons.filled.Close
import androidx.compose.material.icons.filled.Delete
import androidx.compose.material.icons.filled.Info
import androidx.compose.material.icons.filled.MoreVert
import androidx.compose.material.icons.filled.Search
import androidx.compose.material.icons.filled.Sync
import androidx.compose.material.icons.outlined.Inbox
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.shadow
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.hilt.navigation.compose.hiltViewModel
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import androidx.navigation.NavController
import com.loyshowdown.core.data.constants.GameConstants
import com.loyshowdown.core.data.constants.PetAssetMap
import com.loyshowdown.core.data.model.PetBuild
import com.loyshowdown.core.ui.components.BackToTopFab
import com.loyshowdown.core.ui.components.ConfirmDialog
import com.loyshowdown.core.ui.components.DisplayTagChip
import com.loyshowdown.core.ui.components.EmptyState
import com.loyshowdown.core.ui.components.PetSpriteImage
import com.loyshowdown.core.ui.components.SkeletonListRows
import com.loyshowdown.core.ui.components.TypeIcon
import com.loyshowdown.core.ui.theme.LoyThemeColors
import com.loyshowdown.core.ui.theme.Tokens
import com.loyshowdown.core.data.PetBuildViewModel
import com.loyshowdown.core.ui.components.HarmonyTopBar
import com.loyshowdown.core.ui.components.loyCardShadow

/**
 * 精灵配置列表页。
 *
 * 展示用户保存的所有精灵养成配置，支持搜索、多选属性筛选（OR 语义）、
 * 云同步（全量/增量上传 + 从云端恢复）、新建和删除。
 *
 * 云同步状态栏对齐 Flutter _PetBuildSyncStatusBar；
 * 卡片精灵头像 + IV 加点标签对齐 Flutter _PetBuildCard。
 *
 * ✅ 符合 L1-006（数据驱动 LazyColumn）、L1-007（令牌化）
 * ✅ 符合 L2-007（ViewModel+StateFlow 单向数据流）
 */
@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun PetBuildListScreen(
    navController: NavController,
    // embedded=true 时隐藏自身 HarmonyTopBar（对齐 Flutter PetBuildListPage embedded:true 仅隐藏 AppBar，
    // FAB 仍由本页 Scaffold 管理），供 PartyHubScreen「精灵配置」tab 内嵌复用。
    embedded: Boolean = false,
    // 修复（2026-08-20）：PetBuildViewModel 为 @HiltViewModel + @Inject 带参
    // 构造器，必须用 hiltViewModel()（原 viewModel() 找无参构造器会崩溃）。
    viewModel: PetBuildViewModel = hiltViewModel(),
) {
    val uiState by viewModel.uiState.collectAsStateWithLifecycle()
    val filteredBuilds = remember(uiState) { viewModel.filteredBuilds() }
    var showDeleteConfirm by remember { mutableStateOf<String?>(null) }
    val snackbarHostState = remember { SnackbarHostState() }
    // 主滚动列表状态（供回到顶部浮球判定显隐）。
    val listState = rememberLazyListState()

    // 同步消息 → Snackbar（一次性消费，对齐 Flutter ref.listen 同步状态）
    LaunchedEffect(uiState.syncMessage) {
        uiState.syncMessage?.let {
            snackbarHostState.showSnackbar(it)
            viewModel.consumeSyncMessage()
        }
    }

    Scaffold(
        snackbarHost = { SnackbarHost(snackbarHostState) },
        topBar = {
            // embedded 模式下由外层 PartyHubScreen 提供「队伍」标题与 tab 栏，本页不再渲染顶栏。
            if (!embedded) {
                HarmonyTopBar(
                    title = { Text("精灵配置") },
                    colors = TopAppBarDefaults.topAppBarColors(
                        containerColor = MaterialTheme.colorScheme.surface,
                    ),
                )
            }
        },
        floatingActionButton = {
            Row(
                horizontalArrangement = Arrangement.spacedBy(Tokens.Spacing.Sm),
                verticalAlignment = Alignment.CenterVertically,
            ) {
                // 回到顶部（滚动超过一屏显示，公共组件 BackToTopFab）
                BackToTopFab(listState = listState)
                FloatingActionButton(
                    onClick = { navController.navigate("pet_build_edit/new") },
                    containerColor = LoyThemeColors.Primary,
                ) {
                    Icon(Icons.Default.Add, contentDescription = "新建配置")
                }
            }
        },
    ) { padding ->
        Column(
            modifier = Modifier
                .fillMaxSize()
                .padding(padding),
        ) {
            // ── 云同步状态栏（登录 + 服务端已配置时显示；对齐 Flutter _PetBuildSyncStatusBar）──
            if (uiState.syncAvailable) {
                // ADR-186 v1.1：自动同步状态（只读呈现，无操作入口）
                PetBuildSyncStatusBar(
                    isSyncing = uiState.isSyncing,
                    lastSyncAt = uiState.lastSyncAt,
                )
            }

            // ── 搜索栏（对齐 Flutter：Pill 圆角 + 品牌色边框/光标 + 有内容时显示清除按钮）──
            OutlinedTextField(
                value = uiState.searchQuery,
                onValueChange = { viewModel.onSearchQueryChanged(it) },
                // 2026-11-03 B4-8 像素级对齐（实机巡检 E5）：placeholder 文案较长时
                // M3 会按可用宽自动换行、把搜索框撑成两行高（singleLine 只约束输入文本，
                // 不约束 placeholder）。加单行 + 省略号保持搜索框标准高度。
                placeholder = {
                    Text(
                        text = "搜索精灵名 / 形态 / 性格 / 血脉 / 描述",
                        maxLines = 1,
                        overflow = TextOverflow.Ellipsis,
                    )
                },
                leadingIcon = { Icon(Icons.Default.Search, contentDescription = null) },
                trailingIcon = {
                    // 有内容时显示清除按钮（对齐 Flutter suffixIcon clear）
                    if (uiState.searchQuery.isNotEmpty()) {
                        IconButton(onClick = { viewModel.onSearchQueryChanged("") }) {
                            Icon(
                                Icons.Default.Close,
                                contentDescription = "清除搜索",
                                tint = LoyThemeColors.TextTertiary,
                                modifier = Modifier.size(18.dp),
                            )
                        }
                    }
                },
                singleLine = true,
                shape = RoundedCornerShape(Tokens.Radius.Pill),
                colors = OutlinedTextFieldDefaults.colors(
                    focusedBorderColor = LoyThemeColors.Primary,
                    unfocusedBorderColor = LoyThemeColors.Divider,
                    cursorColor = LoyThemeColors.Primary,
                ),
                modifier = Modifier
                    .fillMaxWidth()
                    .padding(horizontal = Tokens.Spacing.Md, vertical = Tokens.Spacing.Sm),
            )

            // ── 属性筛选行（多选 toggle + 属性图标 + 中文名；对齐 Flutter chips 多选 OR）──
            Row(
                modifier = Modifier
                    .fillMaxWidth()
                    .horizontalScroll(rememberScrollState())
                    .padding(horizontal = Tokens.Spacing.Md),
                horizontalArrangement = Arrangement.spacedBy(Tokens.Spacing.Xs),
            ) {
                // "全部" chip：清空所有选中（空集合 = 不过滤）
                FilterChip(
                    selected = uiState.selectedTypes.isEmpty(),
                    onClick = { viewModel.clearTypeFilter() },
                    label = { Text("全部", style = MaterialTheme.typography.labelSmall) },
                    // 隐藏默认对勾（对齐 Flutter showCheckmark: false）
                    leadingIcon = {},
                    border = BorderStroke(
                        width = 1.dp,
                        color = if (uiState.selectedTypes.isEmpty()) {
                            LoyThemeColors.Primary.copy(alpha = 0.4f)
                        } else {
                            LoyThemeColors.Divider
                        },
                    ),
                    shape = RoundedCornerShape(Tokens.Radius.Chip),
                    colors = filterChipColors(),
                )
                viewModel.allTypes.forEach { type ->
                    val selected = uiState.selectedTypes.contains(type)
                    val zhName = Tokens.Type.zhNames[type] ?: type
                    FilterChip(
                        selected = selected,
                        onClick = { viewModel.onTypeToggle(type) },
                        label = {
                            Row(verticalAlignment = Alignment.CenterVertically) {
                                TypeIcon(type = type, zhName = zhName, size = 14.dp)
                                Spacer(Modifier.width(Tokens.Spacing.Xs))
                                Text(
                                    text = zhName,
                                    style = MaterialTheme.typography.labelSmall,
                                    // 选中态主色高亮（对齐 Flutter selectedColor=brand + 文字 brand）
                                    color = if (selected) LoyThemeColors.Primary else Color.Unspecified,
                                    fontWeight = if (selected) FontWeight.SemiBold else FontWeight.Normal,
                                )
                            }
                        },
                        // 隐藏默认对勾（对齐 Flutter showCheckmark: false）
                        leadingIcon = {},
                        border = BorderStroke(
                            width = 1.dp,
                            color = if (selected) LoyThemeColors.Primary.copy(alpha = 0.4f)
                            else LoyThemeColors.Divider,
                        ),
                        shape = RoundedCornerShape(Tokens.Radius.Chip),
                        colors = filterChipColors(),
                    )
                }
            }

            Spacer(Modifier.height(Tokens.Spacing.Sm))

            // ── 配置计数（对齐 Flutter：共 N 个配置 + 有筛选时显示清除筛选）──
            val hasFilter = uiState.searchQuery.isNotEmpty() || uiState.selectedTypes.isNotEmpty()
            Row(
                modifier = Modifier
                    .fillMaxWidth()
                    .padding(horizontal = Tokens.Spacing.Md),
                verticalAlignment = Alignment.CenterVertically,
            ) {
                Text(
                    text = if (hasFilter) {
                        "共 ${filteredBuilds.size} 个配置（共 ${uiState.builds.size} 个）"
                    } else {
                        "共 ${filteredBuilds.size} 个配置"
                    },
                    style = MaterialTheme.typography.bodySmall,
                    color = LoyThemeColors.TextSecondary,
                    modifier = Modifier.weight(1f),
                )
                if (hasFilter) {
                    TextButton(
                        onClick = {
                            // 清除全部筛选（对齐 Flutter _clearFilter：清空搜索 + 类型选择）
                            viewModel.onSearchQueryChanged("")
                            viewModel.clearTypeFilter()
                        },
                        contentPadding = PaddingValues(horizontal = Tokens.Spacing.Sm),
                    ) {
                        Text(
                            text = "清除筛选",
                            style = MaterialTheme.typography.labelSmall,
                            color = LoyThemeColors.Primary,
                        )
                    }
                }
            }

            Spacer(Modifier.height(Tokens.Spacing.Sm))

            // ── 配置列表 ──
            if (uiState.isLoading) {
                SkeletonListRows(modifier = Modifier.fillMaxSize())
            } else if (filteredBuilds.isEmpty()) {
                EmptyState(
                    icon = Icons.Outlined.Inbox,
                    title = if (uiState.builds.isEmpty()) "暂无配置" else "未找到匹配的配置",
                    subtitle = if (uiState.builds.isEmpty()) "点击右下角 + 新建配置" else "尝试修改搜索条件或筛选",
                )
            } else {
                LazyColumn(
                    state = listState,
                    contentPadding = PaddingValues(
                        horizontal = Tokens.Spacing.Md,
                        vertical = Tokens.Spacing.Sm,
                    ),
                    verticalArrangement = Arrangement.spacedBy(Tokens.Spacing.Sm),
                ) {
                    items(filteredBuilds, key = { it.id }) { build ->
                        PetBuildCard(
                            build = build,
                            onClick = { navController.navigate("pet_build_edit/${build.id}") },
                            // B4-8 列表→详情下钻（对齐 Web 卡底操作行「详情」；整卡点击仍=编辑）。
                            onDetail = { navController.navigate("pet_build_detail/${build.id}") },
                            onDelete = { showDeleteConfirm = build.id },
                        )
                    }
                }
            }
        }

        // ── 删除确认弹窗 ──
        showDeleteConfirm?.let { id ->
            ConfirmDialog(
                title = "删除配置",
                message = "确定要删除这个精灵配置吗？",
                onConfirm = {
                    viewModel.deleteBuild(id)
                    showDeleteConfirm = null
                },
                onDismiss = { showDeleteConfirm = null },
            )
        }

    }
}

/** 多选 FilterChip 选中态配色：主色 10% 底 + 主色文字（对齐 Flutter brand 15% 底 + brand 文字；复刻模式规范 #4）。 */
@Composable
private fun filterChipColors() = FilterChipDefaults.filterChipColors(
    selectedContainerColor = LoyThemeColors.Primary.copy(alpha = 0.1f),
    selectedLabelColor = LoyThemeColors.Primary,
    containerColor = LoyThemeColors.SurfaceSecondary,
    labelColor = LoyThemeColors.TextSecondary,
)

/**
 * 精灵配置自动同步状态栏（ADR-186 v1.1：**只呈现，不可点击**）。
 *
 * 用户口径（2026-10-24）：「各端的同步按钮都移除，改成一个不可点击的最近同步时间的呈现」。
 * 实际实现效果：云图标 + 「精灵配置自动同步」+ 最近同步时间；同步中显示进度圈。
 * 全量上传 / 从云端恢复会覆盖数据，已由「拉取→按最新修改合并→上传」自动流程取代。
 */
@Composable
private fun PetBuildSyncStatusBar(
    isSyncing: Boolean,
    lastSyncAt: String?,
) {
    Card(
        // HarmonyUtilityCard 模式：白底 16dp 圆角 + 右下中性阴影 + 0 elevation（对齐 Flutter HarmonyUtilityCard）
        elevation = CardDefaults.cardElevation(defaultElevation = 0.dp),
        shape = RoundedCornerShape(Tokens.Radius.Xl),
        colors = CardDefaults.cardColors(containerColor = MaterialTheme.colorScheme.surface),
        modifier = Modifier
            .fillMaxWidth()
            .padding(horizontal = Tokens.Spacing.Md, vertical = Tokens.Spacing.Sm)
            .loyCardShadow(RoundedCornerShape(Tokens.Radius.Xl)),
    ) {
        Row(
            modifier = Modifier.padding(horizontal = Tokens.Spacing.Md, vertical = Tokens.Spacing.Sm),
            verticalAlignment = Alignment.CenterVertically,
        ) {
            Icon(
                imageVector = if (isSyncing) Icons.Default.Sync else Icons.Default.Cloud,
                contentDescription = null,
                tint = LoyThemeColors.Primary,
                modifier = Modifier.size(20.dp),
            )
            Spacer(Modifier.width(Tokens.Spacing.Sm))
            Column(modifier = Modifier.weight(1f)) {
                Text(
                    text = "精灵配置自动同步",
                    style = MaterialTheme.typography.labelMedium,
                    fontWeight = FontWeight.SemiBold,
                )
                Text(
                    text = when {
                        isSyncing -> "同步中…"
                        lastSyncAt.isNullOrEmpty() -> "尚未同步（登录且联网后自动进行）"
                        else -> "最近同步: ${formatSyncTime(lastSyncAt)}"
                    },
                    style = MaterialTheme.typography.bodySmall,
                    color = LoyThemeColors.TextSecondary,
                )
            }
            if (isSyncing) {
                CircularProgressIndicator(
                    modifier = Modifier.size(16.dp),
                    strokeWidth = 2.dp,
                    color = LoyThemeColors.Primary,
                )
            }
        }
    }
}

/** 精灵配置卡片（B4-8：操作区增「详情」下钻，对齐 Web PetBuildListPage 卡底操作行）。 */
@Composable
private fun PetBuildCard(
    build: PetBuild,
    onClick: () -> Unit,
    onDetail: () -> Unit,
    onDelete: () -> Unit,
) {
    Card(
        // HarmonyUtilityCard 模式：白底 16dp 圆角 + 右下中性阴影 + 0 elevation（对齐 Flutter _PetBuildCard 卡片容器）
        elevation = CardDefaults.cardElevation(defaultElevation = 0.dp),
        onClick = onClick,
        shape = RoundedCornerShape(Tokens.Radius.Xl),
        colors = CardDefaults.cardColors(containerColor = MaterialTheme.colorScheme.surface),
        modifier = Modifier
            .fillMaxWidth()
            .loyCardShadow(RoundedCornerShape(Tokens.Radius.Xl)),
    ) {
        Column(modifier = Modifier.padding(Tokens.Spacing.Md)) {
            Row(verticalAlignment = Alignment.CenterVertically) {
                // 精灵头像（对齐 Flutter PetAvatarSlot：PetSpriteImage + PetAssetMap 拼音映射）
                // 形态级优先（2026-11-06，CORR-LINEUP-029）：卡面已有形态名就必须按形态取图，
                // 否则变体配置（如卡瓦重·雪山附近的样子）显示成默认形态立绘。
                PetSpriteImage(
                    pinyin = PetAssetMap.getPinyinByFormName(build.petName, build.formName)
                        ?: PetAssetMap.getPinyin(build.petName),
                    petName = build.petName,
                    size = 44.dp,
                )
                Spacer(Modifier.width(Tokens.Spacing.Md))
                // 标题行：精灵名 · 形态（单行省略，对齐 Flutter titleMedium bold）
                Text(
                    text = if (build.formName.isNotEmpty()) {
                        "${build.petName} · ${build.formName}"
                    } else {
                        build.petName
                    },
                    style = MaterialTheme.typography.titleMedium,
                    fontWeight = FontWeight.Bold,
                    maxLines = 1,
                    overflow = TextOverflow.Ellipsis,
                    modifier = Modifier.weight(1f),
                )
                // B4-8 详情下钻按钮（删除按钮左侧，对齐 Web 卡底「详情/编辑/删除」操作行；
                // Android 形态差异：操作行收敛为标题行内图标钮）
                IconButton(onClick = onDetail, modifier = Modifier.size(24.dp)) {
                    Icon(
                        Icons.Default.Info,
                        contentDescription = "详情",
                        tint = LoyThemeColors.TextSecondary,
                        modifier = Modifier.size(18.dp),
                    )
                }
                // 删除按钮
                IconButton(onClick = onDelete, modifier = Modifier.size(24.dp)) {
                    Icon(
                        Icons.Default.Delete,
                        contentDescription = "删除",
                        tint = LoyThemeColors.Error.copy(alpha = 0.7f),
                        modifier = Modifier.size(18.dp),
                    )
                }
            }

            // 标签行（Android 附加展示 build.tags，不删除既有功能）
            if (build.tags.isNotEmpty()) {
                Spacer(Modifier.height(Tokens.Spacing.Sm))
                Row(horizontalArrangement = Arrangement.spacedBy(Tokens.Spacing.Xs)) {
                    build.tags.forEach { tag ->
                        DisplayTagChip(label = tag)
                    }
                }
            }

            // 性格 + 血脉 + 个体加点标签（对齐 Flutter _PetBuildCard：_InfoChip 中性浅底 + 二级文字色）
            val infoChips = buildList {
                add(build.nature)
                if (build.bloodline.isNotEmpty()) add(build.bloodline)
                addAll(ivBoostedStats(build))
            }
            if (infoChips.isNotEmpty()) {
                Spacer(Modifier.height(Tokens.Spacing.Sm))
                Row(horizontalArrangement = Arrangement.spacedBy(Tokens.Spacing.Xs)) {
                    infoChips.forEach { label ->
                        BuildInfoChip(label = label)
                    }
                }
            }

            // 技能名（对齐 Flutter：' / ' 分隔 + 未配置技能占位）
            if (build.skillNames.isNotEmpty()) {
                Spacer(Modifier.height(Tokens.Spacing.Sm))
                Text(
                    text = build.skillNames.joinToString(" / "),
                    style = MaterialTheme.typography.bodySmall,
                    color = LoyThemeColors.TextTertiary,
                    maxLines = 2,
                    overflow = TextOverflow.Ellipsis,
                )
            } else {
                Spacer(Modifier.height(Tokens.Spacing.Sm))
                Text(
                    text = "未配置技能",
                    style = MaterialTheme.typography.bodySmall,
                    color = LoyThemeColors.TextTertiary,
                )
            }

            // 描述（对齐 Flutter：italic + 弱文字色，单行省略）
            if (build.description.isNotEmpty()) {
                Spacer(Modifier.height(Tokens.Spacing.Sm))
                Text(
                    text = build.description,
                    style = MaterialTheme.typography.bodySmall,
                    color = LoyThemeColors.TextTertiary,
                    fontStyle = androidx.compose.ui.text.font.FontStyle.Italic,
                    maxLines = 1,
                    overflow = TextOverflow.Ellipsis,
                )
            }
        }
    }
}

/**
 * 信息标签（对齐 Flutter _PetBuildCard._InfoChip：中性浅底 + 二级文字色 + 6dp 圆角）。
 *
 * 与 [DisplayTagChip]（带 # 前缀的展示标签）不同，本组件为无前缀信息标签。
 */
@Composable
private fun BuildInfoChip(label: String) {
    Box(
        modifier = Modifier
            .background(
                color = LoyThemeColors.SurfaceSecondary,
                shape = RoundedCornerShape(Tokens.Radius.Md),
            )
            .padding(horizontal = Tokens.Spacing.Sm, vertical = Tokens.Spacing.Chip),
    ) {
        Text(
            text = label,
            style = MaterialTheme.typography.labelSmall,
            color = LoyThemeColors.TextSecondary,
        )
    }
}

/**
 * 个体值加点标签：仅显示用户选中（>0）的项，内部存储值 ÷6 还原为用户视角的档位。
 *
 * 对齐 Flutter _PetBuildCard._ivLabels：例如 internal=60 → 用户视角 10，标签 "物攻+10"。
 * 换算统一走 GameConstants.ivToUserView（单一真相源，L2-011）；旧数据直存用户视角值
 * （非 ×6）由 PetBuildRepository.normalizeIv 加载时归一化。
 */
private fun ivBoostedStats(build: PetBuild): List<String> {
    val labels = listOf("HP", "物攻", "魔攻", "物防", "魔防", "速度")
    val values = listOf(
        build.ivHp,
        build.ivAttack,
        build.ivMagicAttack,
        build.ivDefense,
        build.ivMagicDefense,
        build.ivSpeed,
    )
    return labels.zip(values).mapNotNull { (label, value) ->
        if (value > 0) "${label}+${GameConstants.ivToUserView(value)}" else null
    }
}

/**
 * 格式化同步时间（ISO 8601 → 统一 `yyyy年MM月dd日 HH:mm`，前缀「上次同步: 」）。
 * 解析失败时原样返回（formatIsoTime 容错）。
 */
private fun formatSyncTime(iso: String): String = "上次同步: ${formatIsoTime(iso)}"
