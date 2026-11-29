package com.loyshowdown.app.ui.screens

import android.util.Log
import android.widget.Toast
import androidx.compose.animation.AnimatedVisibility
import androidx.compose.animation.expandVertically
import androidx.compose.animation.fadeIn
import androidx.compose.animation.fadeOut
import androidx.compose.animation.shrinkVertically
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.grid.GridCells
import androidx.compose.foundation.lazy.grid.LazyVerticalGrid
import androidx.compose.foundation.lazy.grid.items as gridItems
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.lazy.rememberLazyListState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.filled.Add
import androidx.compose.material.icons.filled.ContentPaste
import androidx.compose.material.icons.filled.ExpandMore
import androidx.compose.material.icons.filled.QrCodeScanner
import androidx.compose.material.icons.filled.Search
import androidx.compose.material.icons.filled.Clear
import androidx.compose.material.icons.outlined.Inbox
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.input.nestedscroll.nestedScroll
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.semantics.testTag
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.LifecycleEventObserver
import androidx.lifecycle.compose.LocalLifecycleOwner
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import androidx.hilt.navigation.compose.hiltViewModel
import androidx.navigation.NavController
import com.loyshowdown.core.data.model.PetForm
import com.loyshowdown.core.data.model.ResonanceMagic
import com.loyshowdown.core.data.model.SharedLineup
import com.loyshowdown.core.data.model.Team
import com.loyshowdown.core.data.search.SearchCore
import com.loyshowdown.core.ui.components.BackToTopFab
import com.loyshowdown.core.ui.components.ConfirmDialog
import com.loyshowdown.core.ui.components.EmptyState
import com.loyshowdown.core.ui.components.HarmonyTopBar
import com.loyshowdown.core.ui.components.LocalTeamCard
import com.loyshowdown.core.ui.components.LoyFilterPill
import com.loyshowdown.core.ui.components.LoySearchField
import com.loyshowdown.core.ui.components.PlaceholderSection
import com.loyshowdown.core.ui.components.SkeletonListRows
import com.loyshowdown.core.ui.components.TeamSyncStatusBar
import com.loyshowdown.core.ui.components.rememberCollapseOnScrollUp
import com.loyshowdown.core.ui.theme.LoyThemeColors
import com.loyshowdown.core.ui.theme.Tokens
import com.loyshowdown.feature.team.ui.screens.PetBuildListScreen
import com.loyshowdown.feature.team.ui.screens.PlazaLineupScreen
import com.loyshowdown.app.R
import com.loyshowdown.app.viewmodel.PartyHubViewModel

private val FabClearanceExtra = 96.dp // 布局常量：列表底部 FAB 预留增量

/**
 * 队伍 Hub —— 4-tab 之一（原 ConfigHub，2026-08-26 重命名为 PartyHub）。
 *
 * 子 tab：
 * - 精灵配置：已保存的精灵养成配置列表（PetBuildListScreen）
 * - 阵容配置：已保存队伍列表（teams.db 真实数据），点击进入队伍编辑页
 * - 阵容广场：玩家分享的公开阵容（PlazaLineupScreen，骨架实现）
 *
 * ✅ 符合 L1-003（UI 零业务）、L1-007（令牌化）
 */
@OptIn(ExperimentalMaterial3Api::class, ExperimentalLayoutApi::class)
@Composable
internal fun PartyHubScreen(navController: NavController) {
    Log.d("LoyShowdown", "[PartyHubScreen] 页面加载")
    val viewModel: PartyHubViewModel = hiltViewModel()
    val uiState by viewModel.uiState.collectAsStateWithLifecycle()
    // ADR-129：社区俗称索引版本（本人指认/他人晋升 → 重算搜索）
    val aliasRevision by viewModel.aliasRevision.collectAsStateWithLifecycle()
    var selectedTab by remember { mutableIntStateOf(1) } // 默认阵容配置（与 Flutter initialIndex:1 一致）
    val context = LocalContext.current

    // 删除分流（对齐 Web）：未分享 = 简单确认；已分享 = 取消分享 / 删除阵容三选；
    // 云端失败 → 「仅删除本地」兜底。
    var teamToDelete by remember { mutableStateOf<Team?>(null) }
    var sharedTeamToDelete by remember { mutableStateOf<Team?>(null) }
    var localDeleteFallbackTeam by remember { mutableStateOf<Team?>(null) }

    // 单次提示（Toast，展示后消费防重复弹出）
    LaunchedEffect(uiState.toastMessage) {
        uiState.toastMessage?.let {
            Toast.makeText(context, it, Toast.LENGTH_SHORT).show()
            viewModel.consumeToast()
        }
    }

    // 返回前台自动刷新（对齐 Flutter team_list_page _navigateToEdit 后 ref.invalidate(teamListProvider)）：
    // 从编辑页返回（或底部 tab 切回）触发 ON_RESUME 重新加载，确保刚编辑的阵容立即出现。
    val lifecycleOwner = LocalLifecycleOwner.current
    DisposableEffect(lifecycleOwner) {
        val observer = LifecycleEventObserver { _, event ->
            if (event == Lifecycle.Event.ON_RESUME) {
                viewModel.loadTeams()
            }
        }
        lifecycleOwner.lifecycle.addObserver(observer)
        onDispose { lifecycleOwner.lifecycle.removeObserver(observer) }
    }

    val tabs = listOf(
        stringResource(R.string.config_pet_tab),
        stringResource(R.string.config_team_tab),
        stringResource(R.string.config_plaza_tab),
    )

    Scaffold(
        modifier = Modifier.semantics { testTag = "scaffold_party_hub" },
    ) { padding ->
        // B5（ADR-201 D1）：一级页壳——暖白底 + 品牌标题区 + 分区线（替代单行裸标题）。
        com.loyshowdown.core.ui.components.LoyPageScaffold(
            title = stringResource(R.string.config_title),
            subtitle = stringResource(R.string.config_preset_hint),
            // 说明文案较长（24 字），窄屏 + 大字号下允许折到第二行，不截断（2026-11-20）。
            subtitleMaxLines = 2,
            modifier = Modifier.padding(padding),
        ) {
            // 2026-10-27（ADR-201 D1 对齐 Web PartyHubPage）：页级主 Tab 改下划线式。
            com.loyshowdown.core.ui.components.UnderlineTabRow(
                tabs = tabs,
                selectedIndex = selectedTab,
                onSelect = { index ->
                    Log.d("LoyShowdown", "[PartyHubScreen] 切换 Tab: $index")
                    selectedTab = index
                    if (index == 1) viewModel.loadTeams()
                },
                modifier = Modifier.padding(horizontal = Tokens.Spacing.Lg, vertical = Tokens.Spacing.Sm),
            )

            when (selectedTab) {
                0 -> Box(Modifier.fillMaxSize()) {
                    PetBuildListScreen(navController = navController, embedded = true)
                }
                1 -> TeamConfigTab(
                    teams = uiState.teams,
                    allPets = uiState.allPets,
                    resonanceMagics = uiState.resonanceMagics,
                    myLineups = uiState.myLineups,
                    allTags = uiState.allTags,
                    filterTag = uiState.filterTag,
                    aliasRevision = aliasRevision,
                    aliasesForPet = viewModel::aliasesForPet,
                    isLoading = uiState.isLoading,
                    isLoggedIn = uiState.isLoggedIn,
                    lastSyncAt = uiState.lastSyncAt,
                    syncInProgress = uiState.syncInProgress,
                    onEditTeam = { teamId -> navController.navigate("teams?teamId=$teamId") },
                    onNewTeam = { navController.navigate("teams") },
                    onImportLineup = { navController.navigate("teams?autoImport=true") },
                    onScanLineup = { navController.navigate("lineup_scan") },
                    onOpenSharedLineup = { id -> navController.navigate("plaza_lineup/$id") },
                    onToggleTag = viewModel::toggleTagFilter,
                    onDeleteRequest = { team ->
                        if (team.isShared && team.sharedLineupId != null) {
                            sharedTeamToDelete = team
                        } else {
                            teamToDelete = team
                        }
                    },
                )
                2 -> Box(Modifier.fillMaxSize()) {
                    PlazaLineupScreen(navController = navController, embedded = true)
                }
            }
        }
    }

    // 删除确认（未分享阵容）
    teamToDelete?.let { team ->
        ConfirmDialog(
            title = "删除队伍",
            message = "确定删除「${team.name}」吗？",
            onConfirm = {
                viewModel.deleteTeam(team.id)
                teamToDelete = null
            },
            onDismiss = { teamToDelete = null },
        )
    }

    // 已分享阵容删除三选：取消 / 取消分享（保留本地）/ 删除阵容（服务端 + 本地）
    sharedTeamToDelete?.let { team ->
        SharedTeamDeleteDialog(
            teamName = team.name,
            onDismiss = { sharedTeamToDelete = null },
            onUnshare = {
                viewModel.unshareTeam(team)
                sharedTeamToDelete = null
            },
            onDelete = {
                sharedTeamToDelete = null
                viewModel.deleteSharedTeam(team) { ok ->
                    if (!ok) localDeleteFallbackTeam = team
                }
            },
        )
    }

    // 云端删除失败 → 仅删除本地兜底
    localDeleteFallbackTeam?.let { team ->
        AlertDialog(
            onDismissRequest = { localDeleteFallbackTeam = null },
            title = { Text("云端删除失败") },
            text = {
                Text("广场分享记录未能成功删除（可能是网络问题）。\n是否仍要删除本地阵容？\n本地删除后，广场的分享记录仍会保留，可稍后在广场详情页手动取消分享。")
            },
            confirmButton = {
                TextButton(
                    onClick = {
                        viewModel.deleteTeam(team.id)
                        localDeleteFallbackTeam = null
                    },
                ) {
                    Text("仅删除本地", color = LoyThemeColors.Error)
                }
            },
            dismissButton = {
                TextButton(onClick = { localDeleteFallbackTeam = null }) { Text("取消") }
            },
        )
    }
}

/** 阵容配置 tab：队伍列表 + 云同步状态栏 + 新建/编辑入口 + 搜索/筛选（对齐 Web TeamListPage）。 */
@OptIn(ExperimentalLayoutApi::class)
@Composable
private fun TeamConfigTab(
    teams: List<Team>,
    allPets: List<PetForm>,
    resonanceMagics: List<ResonanceMagic>,
    myLineups: List<SharedLineup>,
    allTags: List<String>,
    filterTag: String?,
    aliasRevision: Int,
    aliasesForPet: (PetForm) -> List<String>,
    isLoading: Boolean,
    isLoggedIn: Boolean,
    lastSyncAt: String?,
    syncInProgress: Boolean,
    onEditTeam: (String) -> Unit,
    onNewTeam: () -> Unit,
    onImportLineup: () -> Unit,
    onScanLineup: () -> Unit,
    onOpenSharedLineup: (String) -> Unit,
    onToggleTag: (String) -> Unit,
    onDeleteRequest: (Team) -> Unit,
) {
    val listState = rememberLazyListState()
    // 顶部工具区（数量 / 扫码 / 导入 / 新建 / 同步条 / 搜索 / 筛选）展开态：
    // 上滑阅读自动收起、下滑不自动展开（只收不放，2026-11-05 用户口径：手机纵向空间有限，
    // 固定按钮行不该常驻）；恢复靠折叠条显式展开。
    var headerExpanded by rememberSaveable { mutableStateOf(true) }
    // 上滑（往下列表）累计超阈值 → 工具区收起；回看方向一律不展开（只收不放）
    val collapseConn = rememberCollapseOnScrollUp(
        collapsed = !headerExpanded,
        onCollapse = { headerExpanded = false },
    )
    var query by remember { mutableStateOf("") }
    var onlyShared by remember { mutableStateOf(false) }
    val petById = remember(allPets) { allPets.associateBy { it.id } }
    val magicById = remember(resonanceMagics) { resonanceMagics.associateBy { it.itemId } }

    // 过滤：已分享 / 标签先行，再走统一搜索核心（队名 + 成员精灵名 + 拼音；主字段零命中时
    // 用社区俗称兜底，ADR-129；与图鉴页同一实现，L1-016）。
    val filteredTeams = remember(teams, query, onlyShared, filterTag, petById, aliasRevision) {
        val byChip = teams.filter { team ->
            (!onlyShared || team.isShared) &&
                (filterTag == null || filterTag in team.tags)
        }
        SearchCore.filterWithAlias(
            byChip,
            query,
            { team ->
                listOf(team.name) + team.slots.mapNotNull { slot ->
                    slot.petFormId?.let { id -> petById[id]?.petName }
                }
            },
            { team ->
                team.slots.flatMap { slot ->
                    slot.petFormId
                        ?.let { id -> petById[id] }
                        ?.let(aliasesForPet)
                        ?: emptyList()
                }
            },
        )
    }

    Box(
        modifier = Modifier
            .fillMaxSize()
            .semantics { testTag = "scaffold_team_list" },
    ) {
        Column(modifier = Modifier.fillMaxSize()) {
            // ── 折叠条（工具区收起时）：搜索入口 + 数量 + 新建，保证最高频动作仍可达 ──
            AnimatedVisibility(visible = !headerExpanded) {
                Row(
                    modifier = Modifier
                        .fillMaxWidth()
                        .padding(horizontal = Tokens.Spacing.Lg, vertical = Tokens.Spacing.Xs),
                    verticalAlignment = Alignment.CenterVertically,
                ) {
                    Row(
                        modifier = Modifier
                            .clip(RoundedCornerShape(Tokens.Radius.Pill))
                            .clickable { headerExpanded = true }
                            .padding(horizontal = Tokens.Spacing.Sm, vertical = 4.dp)
                            .semantics { testTag = "team_header_expand" },
                        verticalAlignment = Alignment.CenterVertically,
                    ) {
                        Icon(
                            Icons.Filled.Search,
                            contentDescription = null,
                            modifier = Modifier.size(14.dp),
                            tint = LoyThemeColors.TextTertiary,
                        )
                        Spacer(Modifier.width(Tokens.Spacing.Xs))
                        Text(
                            text = stringResource(R.string.config_header_collapsed),
                            fontSize = 12.sp,
                            color = LoyThemeColors.TextSecondary,
                        )
                        Icon(
                            Icons.Filled.ExpandMore,
                            contentDescription = null,
                            modifier = Modifier.size(14.dp),
                            tint = LoyThemeColors.TextTertiary,
                        )
                    }
                    Text(
                        text = "${filteredTeams.size} ${stringResource(R.string.config_team_count_suffix)}",
                        fontSize = Tokens.Text.BodySmallSize,
                        color = LoyThemeColors.TextSecondary,
                        textAlign = TextAlign.End,
                        modifier = Modifier.weight(1f),
                    )
                    Spacer(Modifier.width(Tokens.Spacing.Xs))
                    IconButton(onClick = onNewTeam, modifier = Modifier.size(32.dp)) {
                        Icon(
                            Icons.Filled.Add,
                            contentDescription = stringResource(R.string.config_new_team_short),
                            modifier = Modifier.size(18.dp),
                            tint = LoyThemeColors.Primary,
                        )
                    }
                }
            }
            // 工具区：上滑阅读自动收起（见 rememberCollapseOnScrollUp 挂载点）
            AnimatedVisibility(
                visible = headerExpanded,
                enter = expandVertically() + fadeIn(),
                exit = shrinkVertically() + fadeOut(),
            ) {
                Column {
            // ── 页头：数量 + 扫码/导入/新建（ADR-278 D5：主动作行置顶，同步卡下移）──
            Row(
                modifier = Modifier
                    .fillMaxWidth()
                    .padding(horizontal = Tokens.Spacing.Lg, vertical = Tokens.Spacing.Sm),
                verticalAlignment = Alignment.CenterVertically,
            ) {
                Text(
                    // 口径：随搜索/筛选变化（此前用未过滤集合，过滤后数字不动）
                    text = "${filteredTeams.size} ${stringResource(R.string.config_team_count_suffix)}",
                    fontSize = Tokens.Text.BodySmallSize,
                    color = LoyThemeColors.TextSecondary,
                    modifier = Modifier.weight(1f),
                )
                OutlinedButton(
                    onClick = onScanLineup,
                    shape = RoundedCornerShape(Tokens.Radius.Pill),
                    contentPadding = PaddingValues(horizontal = 10.dp),
                    modifier = Modifier.height(40.dp),
                ) {
                    Icon(Icons.Default.QrCodeScanner, contentDescription = null, modifier = Modifier.size(14.dp))
                    Spacer(Modifier.width(Tokens.Spacing.Xs))
                    Text(stringResource(R.string.config_scan_lineup), fontSize = 13.sp, fontWeight = FontWeight.Medium)
                }
                Spacer(Modifier.width(Tokens.Spacing.Sm))
                OutlinedButton(
                    onClick = onImportLineup,
                    shape = RoundedCornerShape(Tokens.Radius.Pill),
                    contentPadding = PaddingValues(horizontal = 10.dp),
                    modifier = Modifier.height(40.dp),
                ) {
                    Icon(Icons.Default.ContentPaste, contentDescription = null, modifier = Modifier.size(14.dp))
                    Spacer(Modifier.width(Tokens.Spacing.Xs))
                    Text(stringResource(R.string.config_import_lineup), fontSize = 13.sp, fontWeight = FontWeight.Medium)
                }
                Spacer(Modifier.width(Tokens.Spacing.Sm))
                Button(
                    onClick = onNewTeam,
                    shape = RoundedCornerShape(Tokens.Radius.Pill),
                    colors = ButtonDefaults.buttonColors(containerColor = LoyThemeColors.Primary),
                    contentPadding = PaddingValues(horizontal = 10.dp),
                    modifier = Modifier.height(40.dp),
                ) {
                    Icon(Icons.Default.Add, contentDescription = null, modifier = Modifier.size(16.dp))
                    Spacer(Modifier.width(Tokens.Spacing.Chip))
                    Text(stringResource(R.string.config_new_team_short), fontSize = 13.sp, fontWeight = FontWeight.SemiBold)
                }
            }

            // ── 阵容云同步状态栏（B2 · ADR-186：登录后显示，只读）──
            if (isLoggedIn) {
                TeamSyncStatusBar(lastSyncAt = lastSyncAt, inProgress = syncInProgress)
            }

            // ── 搜索（ADR-278 D5：40dp / pill / 13sp，共享 LoySearchField）──
            LoySearchField(
                value = query,
                onValueChange = { query = it },
                hint = stringResource(R.string.config_search_team_hint),
                modifier = Modifier.padding(horizontal = Tokens.Spacing.Lg),
            )

            // ── 筛选：全部/仅已分享 + 标签药丸（对齐 Web `shared_filter` + `allTags`）──
            FlowRow(
                modifier = Modifier.padding(horizontal = Tokens.Spacing.Lg, vertical = Tokens.Spacing.Sm),
                horizontalArrangement = Arrangement.spacedBy(Tokens.Spacing.Sm),
                verticalArrangement = Arrangement.spacedBy(Tokens.Spacing.Xs),
            ) {
                LoyFilterPill(
                    text = if (onlyShared) {
                        stringResource(R.string.config_only_shared)
                    } else {
                        stringResource(R.string.config_all_teams)
                    },
                    selected = onlyShared,
                    onClick = { onlyShared = !onlyShared },
                )
                allTags.forEach { tag ->
                    LoyFilterPill(
                        text = tag,
                        selected = filterTag == tag,
                        onClick = { onToggleTag(tag) },
                    )
                }
            }
                } // ── 工具区 Column 结束 ──
            } // ── 工具区 AnimatedVisibility 结束 ──

            when {
                isLoading -> SkeletonListRows(modifier = Modifier.fillMaxSize())

                filteredTeams.isEmpty() -> EmptyState(
                    icon = Icons.Outlined.Inbox,
                    title = if (teams.isEmpty()) stringResource(R.string.config_no_team) else stringResource(R.string.config_no_match_team),
                    subtitle = if (teams.isEmpty()) stringResource(R.string.config_no_team_desc) else null,
                    modifier = Modifier.fillMaxSize(),
                )

                else -> BoxWithConstraints(modifier = Modifier.fillMaxSize()) {
                    val columns = if (maxWidth >= Tokens.Breakpoints.Tablet) 2 else 1
                    val contentPadding = PaddingValues(
                        start = Tokens.Spacing.Lg,
                        end = Tokens.Spacing.Lg,
                        bottom = Tokens.Spacing.Md + FabClearanceExtra,
                    )
                    if (columns == 1) {
                        LazyColumn(
                            state = listState,
                            modifier = Modifier
                                .semantics { testTag = "list_team_list" }
                                .nestedScroll(collapseConn),
                            contentPadding = contentPadding,
                            verticalArrangement = Arrangement.spacedBy(Tokens.Spacing.Sm),
                        ) {
                            items(filteredTeams, key = { it.id }) { team ->
                                TeamCardItem(
                                    team = team,
                                    allPets = allPets,
                                    petById = petById,
                                    magicById = magicById,
                                    myLineups = myLineups,
                                    interactionsLoading = isLoading,
                                    onEditTeam = onEditTeam,
                                    onOpenSharedLineup = onOpenSharedLineup,
                                    onDeleteRequest = onDeleteRequest,
                                )
                            }
                        }
                    } else {
                        LazyVerticalGrid(
                            columns = GridCells.Fixed(2),
                            modifier = Modifier
                                .semantics { testTag = "grid_team_list" }
                                .nestedScroll(collapseConn),
                            contentPadding = contentPadding,
                            horizontalArrangement = Arrangement.spacedBy(Tokens.Spacing.Sm),
                            verticalArrangement = Arrangement.spacedBy(Tokens.Spacing.Sm),
                        ) {
                            gridItems(filteredTeams, key = { it.id }) { team ->
                                TeamCardItem(
                                    team = team,
                                    allPets = allPets,
                                    petById = petById,
                                    magicById = magicById,
                                    myLineups = myLineups,
                                    interactionsLoading = isLoading,
                                    onEditTeam = onEditTeam,
                                    onOpenSharedLineup = onOpenSharedLineup,
                                    onDeleteRequest = onDeleteRequest,
                                )
                            }
                        }
                    }
                }
            }
        }

        // 回到顶部（扫码/导入/新建已上移页头，对齐 Web）
        Row(
            horizontalArrangement = Arrangement.spacedBy(Tokens.Spacing.Sm),
            verticalAlignment = Alignment.CenterVertically,
            modifier = Modifier
                .align(Alignment.BottomEnd)
                .padding(end = Tokens.Spacing.Md, bottom = Tokens.Spacing.Md),
        ) {
            BackToTopFab(listState = listState)
        }
    }
}

/** 单张队伍卡（LazyColumn / LazyVerticalGrid 共用，避免两套 item 布局分叉）。 */
@Composable
private fun TeamCardItem(
    team: Team,
    allPets: List<PetForm>,
    petById: Map<String, PetForm>,
    magicById: Map<Int, ResonanceMagic>,
    myLineups: List<SharedLineup>,
    interactionsLoading: Boolean,
    onEditTeam: (String) -> Unit,
    onOpenSharedLineup: (String) -> Unit,
    onDeleteRequest: (Team) -> Unit,
) {
    // 重复家族（非法阵容）：取已绑定精灵的 familyId，出现重复即标记（对齐 Web hasDuplicateFamily）
    val duplicateFamily = remember(team, petById) {
        val familyIds = team.slots.mapNotNull { slot ->
            slot.petFormId?.let { petById[it]?.familyId }?.takeIf { it.isNotBlank() }
        }
        familyIds.size != familyIds.toSet().size
    }
    LocalTeamCard(
        team = team,
        allPets = allPets,
        onClick = { onEditTeam(team.id) },
        onDelete = { onDeleteRequest(team) },
        resonanceMagic = team.resonanceMagicItemId?.let { magicById[it] },
        sharedLineup = team.sharedLineupId?.let { id -> myLineups.firstOrNull { it.id == id } },
        onInteractionTap = team.sharedLineupId?.let { id -> { onOpenSharedLineup(id) } },
        interactionsLoading = interactionsLoading,
        duplicateFamily = duplicateFamily,
        onPublishRetry = if (team.publishState == "failed") {
            { onEditTeam(team.id) }
        } else null,
    )
}

/** 已分享阵容删除三选（取消 / 取消分享 / 删除阵容，对齐 Web 三选对话框）。 */
@Composable
private fun SharedTeamDeleteDialog(
    teamName: String,
    onDismiss: () -> Unit,
    onUnshare: () -> Unit,
    onDelete: () -> Unit,
) {
    AlertDialog(
        onDismissRequest = onDismiss,
        title = { Text("删除阵容") },
        text = { Text("「$teamName」已分享到广场，请选择操作：") },
        dismissButton = {
            TextButton(onClick = onDismiss) { Text("取消") }
        },
        confirmButton = {
            Row {
                TextButton(onClick = onUnshare) { Text("取消分享") }
                TextButton(onClick = onDelete) {
                    Text("删除阵容", color = LoyThemeColors.Error)
                }
            }
        },
    )
}
