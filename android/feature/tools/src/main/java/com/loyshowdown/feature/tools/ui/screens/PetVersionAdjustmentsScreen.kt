package com.loyshowdown.feature.tools.ui.screens

import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.IntrinsicSize
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxHeight
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.lazy.rememberLazyListState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.filled.ArrowBack
import androidx.compose.material.icons.outlined.ErrorOutline
import androidx.compose.material.icons.outlined.ListAlt
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Scaffold
import androidx.compose.material3.Text
import androidx.compose.material3.TopAppBarDefaults
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.platform.LocalUriHandler
import androidx.compose.ui.platform.UriHandler
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.semantics.testTag
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.hilt.navigation.compose.hiltViewModel
import androidx.navigation.NavController
import com.loyshowdown.core.ui.components.BackToTopFab
import com.loyshowdown.core.ui.components.EmptyState
import com.loyshowdown.core.ui.components.HarmonyTopBar
import com.loyshowdown.core.ui.components.SkeletonListRows
import com.loyshowdown.core.ui.theme.LoyThemeColors
import com.loyshowdown.core.ui.theme.Tokens
import com.loyshowdown.feature.tools.viewmodel.PetVersionAdjustmentsViewModel

/**
 * 版本调整页 —— 竖线时间线列表（ADR-056 新数据链）。
 *
 * 数据源：GET /api/patch-notes/entries（已发布公告的 visible 条目扁平列表，公开）。
 * 分组：精灵条目按 pet_name 分组（精灵级汇总，规则②聚合 + 形态并列备注，对齐 Web
 * PetVersionAdjustmentsPage）；无归属的技能条目归「技能调整」、机制条目归「全局机制」伪组。
 * 方向着色由服务端 direction 字段驱动（增强▲绿 / 削弱▼红 / 混合⇅橙 / 新增＋蓝 / 调整·灰），
 * 数值对比沿用「旧值删除线红 → 新值绿」先例语义（着色 = direction）。
 *
 * 入口联动：精灵详情页「版本调整」带 `petName` 进入 → 按精灵过滤 + 顶部提示「查看全部」
 * 一键回全量（对齐 Web ?pet= 过滤语义）。
 *
 * ✅ 符合 L1-003（UI 零业务逻辑：分组/聚合为展示层纯派生，实现在 PatchEntriesUi.kt）
 * ✅ 符合 L1-007（令牌化 UI；方向色为数据语义色）、L1-010（LazyColumn 长列表）
 */
@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun PetVersionAdjustmentsScreen(
    navController: NavController,
    /** 入口携带的精灵名（精灵详情页进入时过滤该精灵；空 = 显示全部，对齐 Web ?pet=）。 */
    petName: String = "",
    viewModel: PetVersionAdjustmentsViewModel = hiltViewModel(),
) {
    val uiState by viewModel.uiState.collectAsStateWithLifecycle()
    val listState = rememberLazyListState()
    // 「查看全部」展开态（pet 过滤提示行内一键回全量，对齐 Web setSearchParams({})）。
    var showAll by remember { mutableStateOf(false) }
    val filtering = petName.isNotEmpty() && !showAll
    val visibleEntries = if (filtering) {
        uiState.entries.filter { it.petName == petName }
    } else {
        uiState.entries
    }
    val seasons = remember(visibleEntries) { groupForDisplay(visibleEntries) }
    val uriHandler = LocalUriHandler.current

    Scaffold(
        modifier = Modifier.semantics { testTag = "scaffold_pet_version_adjustments" },
        // 回到顶部（滚动超过一屏显示，公共组件 BackToTopFab）
        floatingActionButton = { BackToTopFab(listState = listState) },
        topBar = {
            HarmonyTopBar(
                modifier = Modifier.semantics { testTag = "appbar_pet_version_adjustments" },
                title = { Text("版本调整") },
                navigationIcon = {
                    IconButton(onClick = { navController.popBackStack() }) {
                        Icon(
                            Icons.AutoMirrored.Filled.ArrowBack,
                            contentDescription = "返回",
                        )
                    }
                },
                colors = TopAppBarDefaults.topAppBarColors(
                    containerColor = MaterialTheme.colorScheme.surface,
                ),
            )
        },
    ) { padding ->
        Column(modifier = Modifier.fillMaxSize().padding(padding)) {
            // 过滤提示行（带 pet 进入时显示，对齐 Web D15 提示 + 一键回全量）。
            if (filtering) {
                Row(
                    modifier = Modifier
                        .fillMaxWidth()
                        .padding(horizontal = Tokens.Spacing.Lg, vertical = Tokens.Spacing.Xs),
                    verticalAlignment = Alignment.CenterVertically,
                ) {
                    Text(
                        text = "正在筛选：$petName",
                        fontSize = Tokens.Text.BodySecondarySize,
                        color = LoyThemeColors.TextSecondary,
                    )
                    Spacer(Modifier.width(Tokens.Spacing.Md))
                    Text(
                        text = "查看全部",
                        fontSize = Tokens.Text.BodySecondarySize,
                        color = LoyThemeColors.Primary,
                        fontWeight = FontWeight.SemiBold,
                        modifier = Modifier.clickable { showAll = true },
                    )
                }
            }
            when {
                uiState.isLoading -> {
                    SkeletonListRows(modifier = Modifier.fillMaxSize())
                }
                uiState.error != null -> {
                    EmptyState(
                        icon = Icons.Outlined.ErrorOutline,
                        title = "加载失败",
                        subtitle = uiState.error ?: "未知错误",
                        actionLabel = "重试",
                        onAction = { viewModel.loadEntries() },
                        modifier = Modifier.fillMaxSize(),
                    )
                }
                seasons.isEmpty() -> {
                    EmptyState(
                        icon = Icons.Outlined.ListAlt,
                        title = "暂无版本调整记录",
                        subtitle = "新的精灵平衡性调整将在版本更新后显示在这里",
                        modifier = Modifier.fillMaxSize(),
                    )
                }
                else -> {
                    LazyColumn(
                        state = listState,
                        contentPadding = PaddingValues(
                            start = Tokens.Spacing.Lg,
                            end = Tokens.Spacing.Lg,
                            top = Tokens.Spacing.Md,
                            bottom = Tokens.Spacing.Lg,
                        ),
                        modifier = Modifier.fillMaxSize(),
                    ) {
                        items(seasons, key = { "s:" + (it.seasonId?.toString() ?: "na") }) { season ->
                            Column {
                                SeasonHeaderUi(season.seasonId, season.seasonName)
                                season.batches.forEach { batch ->
                                    BatchHeaderUi(batch = batch, uriHandler = uriHandler)
                                    groupPatchForTimeline(batch.entries).forEach { group ->
                                        PatchTimelineItem(group = group)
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

/** 赛季分段头（S{ id } 赛季名；未归属赛季兜底文案），对齐 Web SeasonHeader。 */
@Composable
private fun SeasonHeaderUi(seasonId: Long?, seasonName: String?) {
    Row(verticalAlignment = Alignment.CenterVertically, modifier = Modifier.padding(top = Tokens.Spacing.Sm, bottom = Tokens.Spacing.Xs)) {
        Text(
            text = seasonId?.let { "S$it" } ?: "未归属赛季",
            fontSize = Tokens.Text.TitleLargeSize,
            fontWeight = FontWeight.Bold,
            color = LoyThemeColors.Primary,
        )
        if (!seasonName.isNullOrEmpty()) {
            Spacer(Modifier.width(Tokens.Spacing.Sm))
            Text(
                text = seasonName,
                fontSize = Tokens.Text.TitleSmallSize,
                fontWeight = FontWeight.SemiBold,
                color = LoyThemeColors.TextPrimary,
            )
        }
    }
}

/** 批次引用头（批次名 + 版本·日期；有原文外链时可点击跳转），对齐 Web BatchHeader。 */
@Composable
private fun BatchHeaderUi(batch: PatchBatchDisplayUi, uriHandler: UriHandler) {
    Row(verticalAlignment = Alignment.CenterVertically, modifier = Modifier.padding(bottom = Tokens.Spacing.Sm)) {
        val hasLink = batch.sourceUrl.isNotEmpty()
        Text(
            text = batch.noteTitle.ifEmpty { batch.version },
            fontSize = Tokens.Text.TitleSmallSize,
            fontWeight = FontWeight.SemiBold,
            color = if (hasLink) LoyThemeColors.Primary else LoyThemeColors.TextPrimary,
            modifier = if (hasLink) {
                Modifier.clickable { runCatching { uriHandler.openUri(batch.sourceUrl) } }
            } else {
                Modifier
            },
        )
        Spacer(Modifier.width(Tokens.Spacing.Sm))
        Text(
            text = "${batch.date} ${batch.version}",
            fontSize = Tokens.Text.CaptionSecondarySize,
            color = LoyThemeColors.TextTertiary,
        )
    }
}

/**
 * 时间线项（对齐 Web 时间线形态）：左列（最新版本号 + 分组标题）+ 中列（圆点 + 竖线）+
 * 右列（按版本分组的调整内容，规则②聚合 + 形态并列备注）。
 */
@Composable
private fun PatchTimelineItem(group: PatchTimelineGroupUi) {
    val versionGroups = remember(group) { groupPatchByVersion(group.entries) }
    Row(
        modifier = Modifier
            .fillMaxWidth()
            .height(IntrinsicSize.Min)
            .padding(bottom = Tokens.Spacing.Lg),
    ) {
        // 左列：最新版本号 + 分组标题（精灵名 / 伪组标题）。
        Column(
            modifier = Modifier.width(88.dp),
            horizontalAlignment = Alignment.End,
        ) {
            Text(
                text = versionGroups.firstOrNull()?.version ?: "",
                fontSize = Tokens.Text.CaptionSecondarySize,
                color = LoyThemeColors.TextTertiary,
            )
            Spacer(Modifier.height(Tokens.Spacing.Chip))
            Text(
                text = group.title,
                fontSize = Tokens.Text.BodySecondarySize,
                fontWeight = FontWeight.SemiBold,
                color = if (group.key.startsWith("pet:")) LoyThemeColors.Primary else LoyThemeColors.TextPrimary,
                maxLines = 2,
                overflow = TextOverflow.Ellipsis,
                textAlign = TextAlign.End,
            )
        }
        Spacer(Modifier.width(Tokens.Spacing.Sm))
        // 中列：圆点 + 竖线（竖线填满行高，对齐时间线形态）。
        Column(
            horizontalAlignment = Alignment.CenterHorizontally,
            modifier = Modifier.width(16.dp),
        ) {
            Box(
                modifier = Modifier
                    .padding(top = Tokens.Spacing.Xs)
                    .size(10.dp)
                    .clip(CircleShape)
                    .background(LoyThemeColors.Primary),
            )
            Box(
                modifier = Modifier
                    .padding(top = Tokens.Spacing.Xs, bottom = Tokens.Spacing.Chip)
                    .width(1.dp)
                    .fillMaxHeight()
                    .background(LoyThemeColors.Divider),
            )
        }
        Spacer(Modifier.width(Tokens.Spacing.Md))
        // 右列：按版本分组的调整内容。
        Column(modifier = Modifier.weight(1f)) {
            for (vg in versionGroups) {
                Text(
                    text = "${vg.date} ${vg.version}",
                    fontSize = Tokens.Text.CaptionSecondarySize,
                    color = LoyThemeColors.TextTertiary,
                    modifier = Modifier.padding(bottom = Tokens.Spacing.Xs),
                )
                vg.rows.forEach { row ->
                    PatchEntryRowView(row = row)
                }
                Spacer(Modifier.height(Tokens.Spacing.Sm))
            }
        }
    }
}

/**
 * 单条调整内容行（规则②合并行）：方向胶囊（符号+标签着色）+ 内容 / 数值对比 + 形态备注 chips。
 */
@Composable
internal fun PatchEntryRowView(row: PatchEntryRowUi) {
    val entry = row.entry
    val (color, prefix, label) = directionStyle(entry.direction)
    Column(modifier = Modifier.padding(bottom = Tokens.Spacing.Xs)) {
        Row(verticalAlignment = Alignment.CenterVertically) {
            // 方向胶囊：底色 12% 透明 + 符号 + 标签（对齐 Web DirectionPill）。
            Row(
                modifier = Modifier
                    .clip(RoundedCornerShape(Tokens.Radius.Full))
                    .background(color.copy(alpha = 0.12f))
                    .padding(horizontal = Tokens.Spacing.Sm, vertical = Tokens.Spacing.Hairline),
                verticalAlignment = Alignment.CenterVertically,
            ) {
                Text(text = prefix, fontSize = Tokens.Text.CaptionSecondarySize, fontWeight = FontWeight.Bold, color = color)
                Spacer(Modifier.width(Tokens.Spacing.Chip))
                Text(text = label, fontSize = Tokens.Text.CaptionSecondarySize, fontWeight = FontWeight.SemiBold, color = color)
            }
            Spacer(Modifier.width(Tokens.Spacing.Sm))
            if (entry.entryType == "stat") {
                Text(
                    text = fieldLabel(entry.field),
                    fontSize = Tokens.Text.BodySecondarySize,
                    color = LoyThemeColors.TextSecondary,
                )
                Spacer(Modifier.width(Tokens.Spacing.Xs))
                Text(
                    text = buildString {
                        append(entry.oldValue)
                        append(" → ")
                        append(entry.newValue)
                    },
                    fontSize = Tokens.Text.BodySecondarySize,
                    fontWeight = FontWeight.Medium,
                    color = color,
                )
            } else {
                Text(
                    text = entry.content,
                    fontSize = Tokens.Text.BodySecondarySize,
                    color = LoyThemeColors.TextPrimary,
                    lineHeight = 18.sp,
                )
            }
        }
        // 形态并列备注（规则②：合并行的形态名 chips）。
        if (row.forms.isNotEmpty()) {
            Row(modifier = Modifier.padding(start = Tokens.Spacing.Xs, top = Tokens.Spacing.Chip)) {
                row.forms.forEach { form ->
                    FormNoteChip(name = form)
                    Spacer(Modifier.width(Tokens.Spacing.Xs))
                }
            }
        }
    }
}

/** 形态备注 chip（弱化描边小胶囊，对齐 Web FormChip）。 */
@Composable
private fun FormNoteChip(name: String) {
    Text(
        text = name,
        fontSize = Tokens.Text.CaptionSecondarySize,
        color = LoyThemeColors.TextSecondary,
        maxLines = 1,
        overflow = TextOverflow.Ellipsis,
        modifier = Modifier
            .clip(RoundedCornerShape(Tokens.Radius.Md))
            .background(LoyThemeColors.SurfaceSecondary)
            .padding(horizontal = Tokens.Spacing.Sm, vertical = Tokens.Spacing.Hairline),
    )
}

/** stat 字段键 → 中文名（与服务端 STAT_LABELS 同源映射）。 */
private fun fieldLabel(field: String): String = when (field) {
    "hp" -> "生命"
    "attack" -> "物攻"
    "magic_attack" -> "魔攻"
    "defense" -> "物防"
    "magic_defense" -> "魔防"
    "speed" -> "速度"
    else -> field
}
