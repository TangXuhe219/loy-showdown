package com.loyshowdown.feature.battleui

import android.util.Log
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.lazy.rememberLazyListState
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.filled.ArrowBack
import androidx.compose.material.icons.filled.Star
import androidx.compose.material.icons.outlined.ErrorOutline
import androidx.compose.material.icons.outlined.FlashOn
import androidx.compose.material.icons.outlined.Search
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.draw.shadow
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.semantics.testTag
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.hilt.navigation.compose.hiltViewModel
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.compose.LifecycleEventEffect
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import androidx.navigation.NavController
import com.loyshowdown.core.data.repository.BattleHistoryItem
import com.loyshowdown.core.data.repository.BattleHistoryMerge
import com.loyshowdown.core.data.repository.BattleHistoryMode
import com.loyshowdown.core.data.repository.BattleSlotView
import com.loyshowdown.core.data.repository.CloudBattleRankSide
import com.loyshowdown.core.ui.components.BackToTopFab
import com.loyshowdown.core.ui.components.EmptyState
import com.loyshowdown.core.ui.components.FilterDropdown
import com.loyshowdown.core.ui.components.PetHeadImage
import com.loyshowdown.core.ui.components.SearchFilterBar
import com.loyshowdown.core.ui.components.SkeletonListRows
import com.loyshowdown.core.ui.theme.LoyThemeColors
import com.loyshowdown.core.ui.theme.Tokens
import com.loyshowdown.core.ui.components.HarmonyTopBar
import com.loyshowdown.core.ui.components.loyCardShadow
import java.time.Instant
import java.time.ZoneId
import java.time.format.DateTimeFormatter

/**
 * 对局历史列表（ADR-293：**云端 PVP + 本机记录统一入口**）。
 *
 * 数据源：BattleListViewModel → 本机 [com.loyshowdown.core.data.repository.BattleHistoryRepository]
 * + 云端 `GET /pvp-battle-records/mine`（助手实战 PVP，三端共享），合并规则见
 * [BattleHistoryMerge]（只按 battleId 精确去重）。
 *
 * 实际实现效果：
 * - 横向战报卡：我方阵容 / 胜负徽章 / 敌方阵容 / 结束时刻+日期+回合数；窄屏横向滚动；
 * - **随机位**：头像 = 抽到的真实形态（f12 解析出的名字/形态），左上角叠「?」角标；
 *   形态未解析 → 「?」占位（不伪造名字，L1-019）；
 * - 筛选：模式（PVP 实战 / 在线对战 / 本地 AI / 选秀 / 左右互搏 / 其他）+ 结果 + 搜索；
 * - 云端未登录/失败 → 顶部提示「仅显示本机记录」（不静默）；失败可重试；
 * - 云端分页 → 列表底部「加载更多」；本机记录在队名旁标「本机」。
 *
 * ✅ 符合 L1-003（UI 仅渲染）、L1-007（令牌化）、L1-019（缺数据不造）
 */
@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun BattleListScreen(
    navController: NavController,
    viewModel: BattleListViewModel = hiltViewModel(),
) {
    Log.d("LoyShowdown", "[BattleListScreen] 页面加载")
    val uiState by viewModel.uiState.collectAsStateWithLifecycle()

    // ADR-296：回到前台静默刷新（从详情删除云端副本后返回 / 打完一局 / 应用回前台）
    LifecycleEventEffect(Lifecycle.Event.ON_RESUME) {
        viewModel.refreshOnResume()
    }

    // 搜索/筛选为页面局部 UI 状态（无 debounce；过滤即时派生）
    var searchQuery by remember { mutableStateOf("") }
    var resultFilter by remember { mutableStateOf<String?>(null) } // null = 全部
    var modeFilter by remember { mutableStateOf<BattleHistoryMode?>(null) } // null = 全部模式
    val listState = rememberLazyListState()

    Scaffold(
        modifier = Modifier.semantics { testTag = "scaffold_battle_list" },
        topBar = {
            HarmonyTopBar(
                modifier = Modifier.semantics { testTag = "appbar_battle_list" },
                title = { Text("对局历史") },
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
        // 回到顶部（滚动超过一屏显示，公共组件 BackToTopFab）
        floatingActionButton = { BackToTopFab(listState = listState) },
    ) { padding ->
        when {
            uiState.isLoading -> SkeletonListRows(modifier = Modifier.fillMaxSize().padding(padding))

            uiState.error != null && uiState.items.isEmpty() -> EmptyState(
                icon = Icons.Outlined.ErrorOutline,
                title = "加载失败",
                subtitle = uiState.error,
                actionLabel = "重试",
                onAction = viewModel::loadBattles,
                modifier = Modifier.fillMaxSize().padding(padding),
            )

            uiState.items.isEmpty() -> EmptyState(
                icon = Icons.Outlined.FlashOn,
                title = "暂无对局记录",
                subtitle = if (!uiState.loggedIn) {
                    "登录后可查看各端共享的对局记录"
                } else {
                    "完成一场对战后这里会显示记录"
                },
                modifier = Modifier.fillMaxSize().padding(padding),
            )

            else -> {
                // 过滤：模式 → 结果 → 搜索（统一搜索核心 ADR-121，字段=对手名/我方名）
                val filtered = remember(uiState.items, searchQuery, resultFilter, modeFilter) {
                    BattleHistoryMerge.filter(
                        items = uiState.items,
                        query = searchQuery,
                        result = resultFilter ?: "any",
                        mode = modeFilter,
                    )
                }
                Column(
                    modifier = Modifier.fillMaxSize().padding(padding),
                ) {
                    // ADR-343：游戏号筛选（同一平台账号下多个号；只有一个号时不占版面）
                    if (uiState.accounts.size > 1) {
                        Row(
                            modifier = Modifier
                                .fillMaxWidth()
                                .horizontalScroll(rememberScrollState())
                                .padding(horizontal = Tokens.Spacing.Lg)
                                .semantics { testTag = "account_filter" },
                            horizontalArrangement = Arrangement.spacedBy(Tokens.Spacing.Xs),
                            verticalAlignment = Alignment.CenterVertically,
                        ) {
                            Text(
                                text = "游戏号",
                                style = MaterialTheme.typography.labelSmall,
                                color = LoyThemeColors.TextTertiary,
                            )
                            AccountFilterChip(
                                label = "全部",
                                selected = uiState.accountUin == null,
                                onClick = { viewModel.setAccountFilter(null) },
                            )
                            uiState.accounts.forEach { account ->
                                val nick = account.nickname?.trim()?.takeIf { it.isNotEmpty() }
                                val tail = account.myPlayerId.toString().takeLast(4)
                                AccountFilterChip(
                                    label = "${nick ?: "…$tail"} · ${account.games}",
                                    selected = uiState.accountUin == account.myPlayerId,
                                    onClick = { viewModel.setAccountFilter(account.myPlayerId) },
                                )
                            }
                        }
                        if (uiState.accountUin != null &&
                            (uiState.localUnstamped > 0 || uiState.unattributed > 0)
                        ) {
                            Text(
                                text = "另有 ${uiState.localUnstamped} 条本机、${uiState.unattributed} 条云端记录" +
                                    "未标注游戏号，仅在「全部」显示。",
                                style = MaterialTheme.typography.labelSmall,
                                color = LoyThemeColors.TextTertiary,
                                modifier = Modifier.padding(horizontal = Tokens.Spacing.Lg),
                            )
                        }
                    }
                    // 搜索 + 模式/结果筛选 + 计数（对齐 Flutter SearchFilterBar）
                    SearchFilterBar(
                        hintText = "搜索对手名称...",
                        searchValue = searchQuery,
                        onSearchChanged = { searchQuery = it },
                        filters = {
                            var modeExpanded by remember { mutableStateOf(false) }
                            FilterDropdown<BattleHistoryMode?>(
                                label = "模式",
                                selectedLabel = modeLabel(modeFilter),
                                expanded = modeExpanded,
                                onExpandedChange = { modeExpanded = it },
                                options = listOf(
                                    null to "全部模式",
                                    BattleHistoryMode.PVP_ASSISTANT to "PVP 实战",
                                    BattleHistoryMode.ONLINE to "在线对战",
                                    BattleHistoryMode.LOCAL_AI to "本地 AI",
                                    BattleHistoryMode.DRAFT to "选秀挑战",
                                    BattleHistoryMode.MANUAL to "左右互搏",
                                    BattleHistoryMode.OTHER to "其他",
                                ),
                                onSelect = { modeFilter = it },
                                modifier = Modifier.weight(1f),
                            )
                            var resultExpanded by remember { mutableStateOf(false) }
                            FilterDropdown<String?>(
                                label = "结果",
                                selectedLabel = when (resultFilter) {
                                    "win" -> "胜"
                                    "loss" -> "负"
                                    "unknown" -> "未判定"
                                    else -> "全部"
                                },
                                expanded = resultExpanded,
                                onExpandedChange = { resultExpanded = it },
                                options = listOf(
                                    null to "全部",
                                    "win" to "胜",
                                    "loss" to "负",
                                    // ADR-252：未判定（游戏无平局，draw 已废弃）
                                    "unknown" to "未判定",
                                ),
                                onSelect = { resultFilter = it },
                                modifier = Modifier.weight(1f),
                            )
                        },
                        resultCount = filtered.size,
                        totalCount = uiState.items.size,
                        hasFilter = searchQuery.isNotEmpty() || resultFilter != null || modeFilter != null,
                        onClearAll = {
                            searchQuery = ""
                            resultFilter = null
                            modeFilter = null
                        },
                    )
                    // 云端状态（未登录 / 失败）：如实提示，绝不把「没拉到」显示成「没有」
                    CloudRecordsHint(
                        loggedIn = uiState.loggedIn,
                        cloudError = uiState.cloudError,
                        onRetry = viewModel::retryCloud,
                        onLogin = { navController.navigate("login") },
                    )
                    Box(
                        modifier = Modifier
                            .weight(1f)
                            .fillMaxWidth(),
                    ) {
                        if (filtered.isEmpty()) {
                            EmptyState(
                                icon = Icons.Outlined.Search,
                                title = "未找到匹配的对局",
                                subtitle = "尝试调整搜索或筛选条件",
                            )
                        } else {
                            LazyColumn(
                                state = listState,
                                contentPadding = PaddingValues(horizontal = Tokens.Spacing.Lg),
                                verticalArrangement = Arrangement.spacedBy(Tokens.Spacing.Sm),
                                modifier = Modifier.fillMaxSize(),
                            ) {
                                items(filtered, key = { it.key }) { item ->
                                    BattleRecordCard(
                                        item = item,
                                        onClick = {
                                            // ADR-296：纯云端全模式记录用 recordUid（PVP 用 battleId，本机用 localId）
                                            val key = item.localId ?: item.battleId ?: item.recordUid
                                            if (key != null) navController.navigate("battle_detail/$key")
                                        },
                                    )
                                }
                                if (uiState.hasMoreCloud) {
                                    item(key = "load_more") {
                                        LoadMoreRow(
                                            loading = uiState.loadingMore,
                                            onLoadMore = viewModel::loadMoreCloud,
                                        )
                                    }
                                }
                            }
                        }
                    }
                }
            }
        }
    }
}

/** 模式中文标签（筛选下拉 + 卡片标签 + 云端全模式详情共用）。 */
internal fun modeLabel(mode: BattleHistoryMode?): String = when (mode) {
    null -> "全部模式"
    BattleHistoryMode.PVP_ASSISTANT -> "PVP 实战"
    BattleHistoryMode.ONLINE -> "在线对战"
    BattleHistoryMode.LOCAL_AI -> "本地 AI"
    BattleHistoryMode.DRAFT -> "选秀挑战"
    BattleHistoryMode.MANUAL -> "左右互搏"
    BattleHistoryMode.OTHER -> "其他"
}

/** ADR-343：游戏号筛选 chip（选中 = 该号；「全部」= null）。 */
@Composable
private fun AccountFilterChip(label: String, selected: Boolean, onClick: () -> Unit) {
    FilterChip(
        selected = selected,
        onClick = onClick,
        label = { Text(text = label, style = MaterialTheme.typography.labelSmall) },
    )
}

/**
 * ADR-343：段位行文案（与服务端投影同口径）。
 *
 * - 大师及以上：`名 · 胜点 · 第 N 名`；`null` 值显示「未采集」，**不显示 0**；
 * - 大师以下：`名 · x/y 星`；
 * - 展示口径 = **开局前**（2026-11-14 用户裁定）：双方都是赛前快照 ⇒ 行尾「（赛前）」。
 */
internal fun rankLineText(side: CloudBattleRankSide): String {
    val name = side.rankName ?: "未采集"
    val body = if (side.isMaster) {
        val score = side.masterScore?.toString() ?: "未采集"
        val order = side.rankOrder?.toString() ?: "未采集"
        "$name · $score 胜点 · 第 $order 名"
    } else {
        "$name · ${side.starNum ?: 0}/${side.starTotal ?: 0} 星"
    }
    return if (side.source == "pre_settle") "$body（赛前）" else body
}

/** 云端记录状态条（未登录提示 / 加载失败 + 重试）。 */@Composable
private fun CloudRecordsHint(
    loggedIn: Boolean,
    cloudError: String?,
    onRetry: () -> Unit,
    onLogin: () -> Unit,
) {
    if (loggedIn && cloudError == null) return
    Row(
        modifier = Modifier
            .fillMaxWidth()
            .padding(horizontal = Tokens.Spacing.Lg, vertical = Tokens.Spacing.Sm)
            .clip(RoundedCornerShape(Tokens.Radius.Md))
            .background(LoyThemeColors.BackgroundSecondary)
            .padding(horizontal = Tokens.Spacing.Md, vertical = Tokens.Spacing.Sm),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        Text(
            text = if (!loggedIn) "登录后可查看各端共享的对局记录" else cloudError.orEmpty(),
            style = MaterialTheme.typography.labelMedium,
            color = LoyThemeColors.TextSecondary,
            modifier = Modifier.weight(1f),
        )
        TextButton(onClick = if (!loggedIn) onLogin else onRetry) {
            Text(
                text = if (!loggedIn) "去登录" else "重试",
                color = LoyThemeColors.Primary,
                fontSize = Tokens.Text.CaptionSize,
            )
        }
    }
}

/** 云端分页加载行。 */
@Composable
private fun LoadMoreRow(loading: Boolean, onLoadMore: () -> Unit) {
    Row(
        modifier = Modifier
            .fillMaxWidth()
            .padding(vertical = Tokens.Spacing.Md),
        horizontalArrangement = Arrangement.Center,
    ) {
        TextButton(onClick = onLoadMore, enabled = !loading) {
            Text(
                text = if (loading) "加载中…" else "加载更多",
                color = if (loading) LoyThemeColors.TextTertiary else LoyThemeColors.Primary,
            )
        }
    }
}

/**
 * 对局记录卡（2026-10-19 按用户参考图重做：横向战报；ADR-293 接统一视图）。
 *
 * 左我方 / 中胜负徽章 / 右敌方 / 最右结束时刻 + 日期 + 回合数。
 * - 双方各展示队名 + 训练家首字徽章 + 6 槽精灵头像（无数据 = 虚线空格位）；
 * - 随机位：真实形态头像 + 左上「?」角标；
 * - 本机来源在队名旁标「本机」（云端记录不标，表示各端共享）。
 *
 * ✅ 符合 L1-003（纯渲染）、L1-007（令牌化）、L1-019（缺数据不造）
 */
@OptIn(ExperimentalMaterial3Api::class)
@Composable
private fun BattleRecordCard(
    item: BattleHistoryItem,
    onClick: () -> Unit,
) {
    val isWin = item.result == "win"
    val isLoss = item.result == "loss"
    val resultColor = when {
        isWin -> LoyThemeColors.Success
        isLoss -> LoyThemeColors.Error
        else -> LoyThemeColors.TextTertiary
    }
    val resultLabel = when {
        isWin -> "胜"
        isLoss -> "负"
        // ADR-252：未判定（不是「平」——游戏无平局，draw 已废弃）
        else -> "未判定"
    }
    val myBackground = when {
        isWin -> LoyThemeColors.Success.copy(alpha = 0.12f)
        isLoss -> LoyThemeColors.Error.copy(alpha = 0.10f)
        else -> LoyThemeColors.TextTertiary.copy(alpha = 0.06f)
    }
    // ADR-333 P1：我方名 = 协议身份表昵称（云端带回）。云端/跨端记录查不到昵称时
    // **显式**标「昵称未采集」——不再用本机 OCR 名或笼统的「我方队伍」掩盖身份缺口
    // （用户 2026-11-10：多账号下「我方队伍」无法区分是哪一局哪个号）。
    val myName = item.playerName
        ?: if (item.source == "cloud" || item.source == "client") "昵称未采集" else "我方队伍"
    val enemyName = item.opponentName ?: "对手"

    Surface(
        onClick = onClick,
        modifier = Modifier
            .fillMaxWidth()
            .loyCardShadow(RoundedCornerShape(Tokens.Radius.Xl)),
        shape = RoundedCornerShape(Tokens.Radius.Xl),
        color = MaterialTheme.colorScheme.surface,
    ) {
        // 参考图为宽幅战报：窄屏（手机）横向滚动查看完整双方阵容，不压缩到不可读。
        Box(
            modifier = Modifier
                .fillMaxWidth()
                .horizontalScroll(rememberScrollState()),
        ) {
            Row(
                modifier = Modifier
                    .width(560.dp)
                    // ADR-343：有段位行时加高一行（无段位数据保持原高，不留空）。
                    .height(if (item.ranks != null) 132.dp else 112.dp),
            ) {
                BattleTeamSide(
                    name = myName,
                    slots = item.mySlots,
                    alignEnd = false,
                    winner = isWin,
                    background = myBackground,
                    tagLabel = modeLabel(item.mode),
                    // ADR-293/296：来源标签——`client` = 云端全模式（其他设备）→「云端」；
                    // `local` = 本机；旧助手记录（pre-1.0.32，无 battleId）标「本机旧记录」
                    // （可能与云端同局并存，不假装已关联，L1-019）。
                    sourceLabel = when {
                        item.source == "client" -> "云端"
                        item.source == "local" -> if (
                            item.mode == BattleHistoryMode.PVP_ASSISTANT && item.battleId == null
                        ) {
                            "本机旧记录"
                        } else {
                            "本机"
                        }
                        else -> null
                    },
                    modifier = Modifier.weight(1f),
                    // ADR-343：我方段位（赛后；无 f22 ⇒ null 不渲染）。
                    rank = item.ranks?.my,
                )
                BattleResultEmblem(label = resultLabel, color = resultColor)
                BattleTeamSide(
                    name = enemyName,
                    slots = item.oppSlots,
                    alignEnd = true,
                    winner = isLoss,
                    background = LoyThemeColors.BackgroundSecondary,
                    tagLabel = null,
                    sourceLabel = null,
                    modifier = Modifier.weight(1f),
                    // ADR-343：对手只有赛前快照（函数内自动加「赛前」标注）。
                    rank = item.ranks?.opponent,
                )
                Box(
                    modifier = Modifier
                        .width(1.dp)
                        .fillMaxHeight()
                        .background(LoyThemeColors.Divider),
                )
                BattleTimeColumn(endedAtMs = item.endedAtMs, totalTurns = item.totalTurns ?: 0)
            }
        }
    }
}

/** 战报单侧（队名 + 训练家首字徽章 + 6 槽小头像）。 */
@Composable
private fun BattleTeamSide(
    name: String,
    slots: List<BattleSlotView?>,
    alignEnd: Boolean,
    winner: Boolean,
    background: Color,
    tagLabel: String?,
    sourceLabel: String?,
    modifier: Modifier = Modifier,
    /** ADR-343：该侧段位（null = 本局无段位数据 ⇒ 不渲染该行）。 */
    rank: CloudBattleRankSide? = null,
) {
    Column(
        modifier = modifier
            .fillMaxHeight()
            .background(background)
            .padding(horizontal = Tokens.Spacing.Md, vertical = Tokens.Spacing.Sm),
        horizontalAlignment = if (alignEnd) Alignment.End else Alignment.Start,
        verticalArrangement = Arrangement.Center,
    ) {
        Row(
            modifier = Modifier.fillMaxWidth(),
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = if (alignEnd) Arrangement.End else Arrangement.Start,
        ) {
            if (!alignEnd) {
                TrainerBadge(name = name, winner = winner)
                Spacer(Modifier.width(Tokens.Spacing.Sm))
            }
            Text(
                text = name,
                style = MaterialTheme.typography.bodyMedium,
                fontWeight = FontWeight.Bold,
                maxLines = 1,
                overflow = TextOverflow.Ellipsis,
                modifier = Modifier.weight(1f, fill = false),
            )
            // 模式 / 本机来源标签只挂我方半区（敌方半区保持简洁）
            if (!alignEnd) {
                if (tagLabel != null) {
                    Spacer(Modifier.width(Tokens.Spacing.Xs))
                    MiniTag(text = tagLabel, primary = false)
                }
                if (sourceLabel != null) {
                    Spacer(Modifier.width(Tokens.Spacing.Xs))
                    MiniTag(text = sourceLabel, primary = true)
                }
            }
            if (alignEnd) {
                Spacer(Modifier.width(Tokens.Spacing.Sm))
                TrainerBadge(name = name, winner = winner)
            }
        }
        // ADR-343：段位行（大师 = 名 · 胜点 · 名次；低段 = 名 · x/y 星；对手加「赛前」）
        if (rank != null) {
            Text(
                text = rankLineText(rank),
                style = MaterialTheme.typography.labelSmall,
                color = LoyThemeColors.TextSecondary,
                maxLines = 1,
                overflow = TextOverflow.Ellipsis,
                textAlign = if (alignEnd) TextAlign.End else TextAlign.Start,
                modifier = Modifier.fillMaxWidth(),
            )
        }
        Spacer(Modifier.height(Tokens.Spacing.Sm))
        Row(
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = if (alignEnd) Arrangement.End else Arrangement.Start,
        ) {
            repeat(6) { i ->
                val slot = slots.getOrNull(i)
                Box(
                    modifier = Modifier
                        .padding(end = if (i < 5) 4.dp else 0.dp)
                        .size(26.dp),
                    contentAlignment = Alignment.Center,
                ) {
                    BattleSlotCell(slot)
                }
            }
        }
    }
}

/** 单槽渲染（空槽 / 形态未解析 / 正常头像 + 随机位角标）。列表卡与云端详情共用。 */
@Composable
internal fun BattleSlotCell(slot: BattleSlotView?) {
    if (slot == null) {
        DashedSlot(placeholder = null)
        return
    }
    val name = slot.name
    // 形态未解析（图鉴缺口）：如实显示「?」，不伪造名字
    if (name == null) {
        DashedSlot(placeholder = "?")
        return
    }
    val badge: (@Composable BoxScope.() -> Unit)? = if (slot.isRandom) {
        { RandomSlotBadge() }
    } else {
        null
    }
    PetHeadImage(
        petName = name,
        formName = slot.formName,
        size = 26.dp,
        badge = badge,
    )
}

/** 虚线空槽（`placeholder` 非空时显示字符，如「?」）。 */
@Composable
private fun DashedSlot(placeholder: String?) {
    Box(
        modifier = Modifier
            .size(26.dp)
            .border(1.dp, LoyThemeColors.Divider, RoundedCornerShape(7.dp)),
        contentAlignment = Alignment.Center,
    ) {
        if (placeholder != null) {
            Text(
                text = placeholder,
                fontSize = 12.sp,
                fontWeight = FontWeight.Bold,
                color = LoyThemeColors.TextTertiary,
            )
        }
    }
}

/** 随机位「?」角标（ADR-293 用户口径：左上角；含义 = 该槽是随机精灵，头像仍是真实形态）。 */
@Composable
private fun RandomSlotBadge() {
    Box(
        modifier = Modifier
            .size(13.dp)
            .clip(CircleShape)
            .background(LoyThemeColors.Primary)
            .border(1.5.dp, MaterialTheme.colorScheme.surface, CircleShape)
            .semantics { contentDescription = "随机精灵" },
        contentAlignment = Alignment.Center,
    ) {
        Text(
            text = "?",
            color = Color.White,
            fontSize = 8.sp,
            fontWeight = FontWeight.ExtraBold,
        )
    }
}

/** 极简标签（模式 / 本机来源）。 */
@Composable
private fun MiniTag(text: String, primary: Boolean) {
    Text(
        text = text,
        fontSize = Tokens.Text.TinySize,
        color = if (primary) LoyThemeColors.Primary else LoyThemeColors.TextTertiary,
        maxLines = 1,
        modifier = Modifier
            .clip(RoundedCornerShape(Tokens.Radius.Full))
            .background(
                if (primary) {
                    LoyThemeColors.Primary.copy(alpha = 0.10f)
                } else {
                    MaterialTheme.colorScheme.surface
                },
            )
            .border(
                1.dp,
                if (primary) LoyThemeColors.Primary.copy(alpha = 0.40f) else LoyThemeColors.Divider,
                RoundedCornerShape(Tokens.Radius.Full),
            )
            .padding(horizontal = 6.dp, vertical = 1.dp),
    )
}

/** 训练家首字徽章（记录不含头像 URL，不伪造；胜方加星标）。 */
@Composable
private fun TrainerBadge(name: String, winner: Boolean) {
    Row(verticalAlignment = Alignment.CenterVertically) {
        Box(
            modifier = Modifier
                .size(30.dp)
                .clip(CircleShape)
                .background(LoyThemeColors.Primary.copy(alpha = 0.16f))
                .border(1.dp, LoyThemeColors.Divider, CircleShape),
            contentAlignment = Alignment.Center,
        ) {
            Text(
                text = name.trim().take(1).ifBlank { "?" },
                fontSize = 13.sp,
                fontWeight = FontWeight.Bold,
                color = LoyThemeColors.Primary,
            )
        }
        if (winner) {
            Icon(
                Icons.Default.Star,
                contentDescription = "胜方",
                tint = LoyThemeColors.Warning,
                modifier = Modifier.size(14.dp),
            )
        }
    }
}

/** 中央胜负徽章（单字结果 + 结果色块）。 */
@Composable
private fun BattleResultEmblem(label: String, color: Color) {
    Box(
        modifier = Modifier
            .width(72.dp)
            .fillMaxHeight()
            .padding(vertical = Tokens.Spacing.Sm),
        contentAlignment = Alignment.Center,
    ) {
        Box(
            modifier = Modifier
                .size(52.dp)
                .clip(RoundedCornerShape(Tokens.Radius.Lg))
                .background(color),
            contentAlignment = Alignment.Center,
        ) {
            Text(
                text = label,
                color = MaterialTheme.colorScheme.surface,
                // 单字（胜/负）用大字号；三字「未判定」按 52dp 徽章收字号（ADR-252）。
                fontSize = if (label.length >= 3) 14.sp else 24.sp,
                fontWeight = FontWeight.Black,
            )
        }
    }
}

/** 最右结束时刻 / 日期 / 回合数。 */
@Composable
private fun BattleTimeColumn(endedAtMs: Long, totalTurns: Int) {
    Column(
        modifier = Modifier
            .width(76.dp)
            .fillMaxHeight()
            .background(MaterialTheme.colorScheme.surface)
            .padding(vertical = Tokens.Spacing.Sm),
        horizontalAlignment = Alignment.CenterHorizontally,
        verticalArrangement = Arrangement.Center,
    ) {
        Text(
            text = formatClock(endedAtMs),
            fontSize = 17.sp,
            fontWeight = FontWeight.ExtraBold,
            color = LoyThemeColors.TextPrimary,
        )
        Text(
            text = formatDate(endedAtMs),
            style = MaterialTheme.typography.labelSmall,
            color = LoyThemeColors.TextTertiary,
        )
        Text(
            text = "$totalTurns 回合",
            style = MaterialTheme.typography.labelSmall,
            color = LoyThemeColors.TextTertiary,
        )
    }
}

private val CLOCK_FORMATTER: DateTimeFormatter = DateTimeFormatter.ofPattern("HH:mm")
private val DATE_FORMATTER: DateTimeFormatter = DateTimeFormatter.ofPattern("yyyy-MM-dd")

/** 结束时刻（本地时区 "HH:mm"；时间无效 → "—"）。 */
private fun formatClock(endedAtMs: Long): String {
    if (endedAtMs <= 0L) return "—"
    return try {
        Instant.ofEpochMilli(endedAtMs).atZone(ZoneId.systemDefault()).format(CLOCK_FORMATTER)
    } catch (_: Exception) {
        "—"
    }
}

/** 结束日期（本地时区 "yyyy-MM-dd"；时间无效 → 空串）。 */
private fun formatDate(endedAtMs: Long): String {
    if (endedAtMs <= 0L) return ""
    return try {
        Instant.ofEpochMilli(endedAtMs).atZone(ZoneId.systemDefault()).format(DATE_FORMATTER)
    } catch (_: Exception) {
        ""
    }
}
