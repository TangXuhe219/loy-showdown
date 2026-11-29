package com.loyshowdown.feature.battleui

import android.util.Log
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.LazyListState
import androidx.compose.foundation.lazy.itemsIndexed
import androidx.compose.foundation.lazy.rememberLazyListState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.filled.ArrowBack
import androidx.compose.material.icons.outlined.MovieFilter
import androidx.compose.material.icons.outlined.ErrorOutline
import androidx.compose.material.icons.outlined.FlashOn
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.hilt.navigation.compose.hiltViewModel
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import androidx.navigation.NavController
import com.loyshowdown.core.data.repository.BattleHistoryRepository
import com.loyshowdown.core.data.repository.BattleHistoryMerge
import com.loyshowdown.core.data.repository.ClientBattleRecordRow
import com.loyshowdown.core.data.repository.CloudBattleRankSide
import com.loyshowdown.core.data.repository.CloudBattleRecord
import com.loyshowdown.core.data.repository.TruthReplayFacts
import com.loyshowdown.core.ui.components.EmptyState
import com.loyshowdown.core.ui.components.BackToTopFab
import com.loyshowdown.core.ui.components.SkeletonDetailPage
import com.loyshowdown.core.ui.theme.LoyThemeColors
import com.loyshowdown.core.ui.theme.Tokens
import com.loyshowdown.core.ui.components.HarmonyTopBar
import org.json.JSONArray
import org.json.JSONObject

// ── 页面 ──────────────────────────────────────────────────────────────

/**
 * 对战详情/回放页。
 *
 * 展示历史对局的完整信息：头部对战信息（结果/对手/回合数）+ 逐回合事件回放。
 *
 * 数据源（2026-08-21 重写，移除 mockBattleDetail）：
 * - BattleDetailViewModel → BattleHistoryRepository.loadById（本地 SharedPreferences JSON，
 *   对齐 Flutter battleDetailProvider(battleId) / battleTurnsProvider(battleId) 读本地 battles 表）
 * - record.turns（List<List<String>>，Rust battle_log 按回合切分的简化文本版）逐回合渲染；
 *   空 turns 展示「该对局无回放数据」占位（对齐 Flutter _TurnsList 空态）
 * - 事件行保留原 BattleEventLog.parseEventLine 风格（左侧色条按事件类型着色）
 *
 * 布局对齐（2026-08-23）：移除「我方/敌方队伍」与「随机精灵识别」区块（Flutter 无）、
 * 回合块去卡片化（对齐 Flutter _TurnBlock 纯文本）、头部下补 Divider、移除「回合记录」标题。
 *
 * ✅ 符合 L1-003（UI 零业务）、L1-007（令牌化）、L2-005（const Widget 优先）
 */
@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun BattleDetailScreen(
    battleId: String,
    navController: NavController,
    viewModel: BattleDetailViewModel = hiltViewModel(),
) {
    Log.d("LoyShowdown", "[BattleDetailScreen] 页面加载 battleId=$battleId")
    val uiState by viewModel.uiState.collectAsStateWithLifecycle()
    val listState = rememberLazyListState()

    LaunchedEffect(battleId) {
        viewModel.loadBattle(battleId)
    }

    // ADR-296：删除云端全模式记录成功 → 回列表
    LaunchedEffect(uiState.deleted) {
        if (uiState.deleted) navController.popBackStack()
    }

    Scaffold(
        topBar = {
            HarmonyTopBar(
                // 标题对齐 Flutter battle_detail_page AppBar「对局详情」
                title = { Text("对局详情") },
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
            uiState.isLoading -> SkeletonDetailPage(modifier = Modifier.fillMaxSize().padding(padding))

            uiState.error != null -> EmptyState(
                icon = Icons.Outlined.ErrorOutline,
                title = "加载失败",
                subtitle = uiState.error,
                actionLabel = "重试",
                onAction = { viewModel.loadBattle(battleId) },
                modifier = Modifier.fillMaxSize().padding(padding),
            )

            uiState.record != null -> BattleDetailContent(
                record = uiState.record!!,
                listState = listState,
                cloudCopyExists = uiState.clientRecord != null,
                cloudCopyDeleted = uiState.cloudCopyDeleted,
                deleting = uiState.deleting,
                deleteError = uiState.deleteError,
                onDeleteCloudCopy = viewModel::deleteCloudRecord,
                modifier = Modifier.padding(padding),
            )

            // ADR-293：本机无记录 → 云端记录分支（无逐回合回放，页面如实说明）
            uiState.cloudRecord != null -> CloudBattleDetailContent(
                record = uiState.cloudRecord!!,
                replayFacts = uiState.replayFacts,
                replayFactsLoading = uiState.replayFactsLoading,
                listState = listState,
                modifier = Modifier.padding(padding),
            )

            // ADR-296：云端全模式记录（其他设备同步来的本地模式局；可删除云端副本）
            uiState.clientRecord != null -> CloudClientBattleDetailContent(
                record = uiState.clientRecord!!,
                deleting = uiState.deleting,
                deleteError = uiState.deleteError,
                onDelete = viewModel::deleteCloudRecord,
                listState = listState,
                modifier = Modifier.padding(padding),
            )

            else -> EmptyState(
                icon = Icons.Outlined.FlashOn,
                title = "未找到对战记录",
                subtitle = "该对战记录可能已被删除",
                modifier = Modifier.fillMaxSize().padding(padding),
            )
        }
    }
}

// ── 内容主体 ──────────────────────────────────────────────────────────

@Composable
private fun BattleDetailContent(
    record: BattleHistoryRepository.BattleRecord,
    listState: LazyListState,
    /** ADR-296 Q4：本机记录在云端有同步副本（可删除云端副本）。 */
    cloudCopyExists: Boolean = false,
    cloudCopyDeleted: Boolean = false,
    deleting: Boolean = false,
    deleteError: String? = null,
    onDeleteCloudCopy: (() -> Unit)? = null,
    modifier: Modifier = Modifier,
) {
    var confirmDelete by remember { mutableStateOf(false) }
    // ADR-388（2026-11-23 用户三问拍板）：回合记录默认「行动」视图；「详细」保留阶段头与全量事件。
    var detailedTurns by remember { mutableStateOf(false) }
    if (confirmDelete) {
        AlertDialog(
            onDismissRequest = { confirmDelete = false },
            title = { Text("删除云端副本") },
            text = { Text("删除这条记录的云端副本？仅影响云端，本机原始记录不受影响。") },
            confirmButton = {
                TextButton(onClick = {
                    confirmDelete = false
                    onDeleteCloudCopy?.invoke()
                }) { Text("删除", color = LoyThemeColors.Error) }
            },
            dismissButton = {
                TextButton(onClick = { confirmDelete = false }) { Text("取消") }
            },
        )
    }
    LazyColumn(
        state = listState,
        modifier = modifier.fillMaxSize(),
        contentPadding = PaddingValues(Tokens.Spacing.Md),
        verticalArrangement = Arrangement.spacedBy(Tokens.Spacing.Md),
    ) {
        // ── 对战信息头部 ──
        item(key = "info_card") {
            BattleInfoCard(record = record)
        }

        // 头部下分割线（对齐 Flutter battle_detail_page：_BattleHeader 下 Divider height 1）。
        item(key = "header_divider") {
            Divider(thickness = 1.dp, color = LoyThemeColors.Divider)
        }

        // ── 回合记录（对齐 Flutter：无「回合记录」SectionTitle，头部后直接列回合块） ──
        if (record.structuredTurns.isNotEmpty()) {
            // P1-10：结构化回合优先（eventsJson 事件行渲染；action0/1/stateSnapshot 随记录落库，
            // 对齐 Flutter battle_detail_page 读 battle_turns.eventsJson 的渲染路径）
            // ADR-388：默认行动视图（只保留行动行）；详细模式保留阶段头与全量事件。
            item(key = "turns_mode") {
                Row(verticalAlignment = Alignment.CenterVertically) {
                    DetailTurnsModeTab(label = "行动", selected = !detailedTurns) { detailedTurns = false }
                    Spacer(Modifier.width(Tokens.Spacing.Xs))
                    DetailTurnsModeTab(label = "详细", selected = detailedTurns) { detailedTurns = true }
                }
            }
            itemsIndexed(
                items = record.structuredTurns,
                key = { index, _ -> "turn_$index" },
            ) { index, st ->
                StructuredTurnBlock(
                    turnNumber = index + 1,
                    eventsJson = st.eventsJson,
                    detailed = detailedTurns,
                )
            }
        } else if (record.turns.isEmpty()) {
            // 空回放占位（对齐 Flutter _TurnsList 空态：早期对局或本地模拟未落 turns）
            item(key = "turns_empty") {
                EmptyTurnsPlaceholder()
            }
        } else {
            itemsIndexed(
                items = record.turns,
                key = { index, _ -> "turn_$index" },
            ) { index, events ->
                TurnBlock(turnNumber = index + 1, events = events)
            }
        }

        // ADR-296 Q4：本机记录在云端有同步副本 ⇒ 可删除云端副本（本机记录保留）
        if (cloudCopyExists) {
            item(key = "cloud_copy_delete") {
                Row(
                    modifier = Modifier.fillMaxWidth().padding(horizontal = Tokens.Spacing.Lg),
                    verticalAlignment = Alignment.CenterVertically,
                    horizontalArrangement = Arrangement.spacedBy(Tokens.Spacing.Sm),
                ) {
                    Text(
                        text = "该局已同步到云端（多端可见）",
                        style = MaterialTheme.typography.labelSmall,
                        color = LoyThemeColors.TextTertiary,
                        modifier = Modifier.weight(1f),
                    )
                    OutlinedButton(
                        onClick = { confirmDelete = true },
                        enabled = !deleting,
                        colors = ButtonDefaults.outlinedButtonColors(contentColor = LoyThemeColors.Error),
                    ) {
                        Text(if (deleting) "删除中…" else "删除云端副本")
                    }
                }
            }
        }
        if (cloudCopyDeleted) {
            item(key = "cloud_copy_deleted") {
                Text(
                    text = "云端副本已删除（本机记录保留）",
                    style = MaterialTheme.typography.labelSmall,
                    color = LoyThemeColors.TextTertiary,
                    modifier = Modifier.padding(horizontal = Tokens.Spacing.Lg),
                )
            }
        }
        if (deleteError != null) {
            item(key = "cloud_copy_delete_error") {
                Text(
                    text = deleteError,
                    style = MaterialTheme.typography.labelMedium,
                    color = LoyThemeColors.Error,
                    modifier = Modifier.padding(horizontal = Tokens.Spacing.Lg),
                )
            }
        }

        // 底部留白
        item(key = "bottom_spacer") {
            Spacer(Modifier.height(Tokens.Spacing.Md))
        }
    }
}

/**
 * 对战信息头部（对齐 Flutter _BattleHeader：玩家名 + 结果徽章 + 对手名 + 回合数，无卡片容器）。
 *
 * 实际实现效果：
 * - 与 Flutter 一致：非卡片纯文字区（padding Lg），一行「我方名 + 结果徽章 + 敌方名」，
 *   徽章 = 语义色 15% 底 + 圆角 + bold 字
 * - 副标题：回合数 + 结束原因 + 对局来源（P1-5 补齐 endReason 字段链后对齐参考端
 *   '回合数：N　·　结束原因：X' 行；旧记录无 endReason 展示「未知」，不造近似值）
 */
@Composable
private fun BattleInfoCard(record: BattleHistoryRepository.BattleRecord) {
    val isWin = record.result == "win"
    val isLoss = record.result == "loss"
    // 语义色（胜利=success、失败=error、未判定=中性；ADR-252 无平局第三态）
    val resultColor = when {
        isWin -> LoyThemeColors.Success
        isLoss -> LoyThemeColors.Error
        else -> LoyThemeColors.TextSecondary
    }

    Column(
        modifier = Modifier
            .fillMaxWidth()
            .padding(Tokens.Spacing.Lg),
    ) {
        Row(verticalAlignment = Alignment.CenterVertically) {
            // 我方名（左，bold）
            Text(
                text = record.myTeamName,
                style = MaterialTheme.typography.bodyLarge,
                fontWeight = FontWeight.Bold,
                maxLines = 1,
                overflow = TextOverflow.Ellipsis,
                modifier = Modifier.weight(1f),
            )
            // 结果徽章（对齐 Flutter：resultColor 15% 底 + 圆角 + bold 字）
            Box(
                modifier = Modifier
                    .clip(RoundedCornerShape(Tokens.Radius.Md))
                    .background(resultColor.copy(alpha = 0.15f))
                    .padding(horizontal = Tokens.Spacing.Md, vertical = Tokens.Spacing.Xs),
            ) {
                Text(
                    text = record.resultLabel,
                    fontWeight = FontWeight.Bold,
                    color = resultColor,
                )
            }
            Spacer(Modifier.width(Tokens.Spacing.Sm))
            // 敌方名（右，bold，右对齐；空值兜底「本地模拟」对齐 Flutter）
            Text(
                text = record.enemyTeamName.ifBlank { "本地模拟" },
                style = MaterialTheme.typography.bodyLarge,
                fontWeight = FontWeight.Bold,
                textAlign = TextAlign.End,
                maxLines = 1,
                overflow = TextOverflow.Ellipsis,
                modifier = Modifier.weight(1f),
            )
        }
        Spacer(Modifier.height(Tokens.Spacing.Sm))
        // 副标题（12sp 弱灰；回合数 + 结束原因 + 对局来源，P1-5 对齐 Flutter/Web 副标题行；
        // 全角空格 + · 分隔与参考端排版一致）
        Text(
            text = "回合数：${record.totalTurns}　·　结束原因：${record.endReasonLabel}　·　${record.matchTypeLabel}",
            style = MaterialTheme.typography.bodySmall,
            color = LoyThemeColors.TextTertiary,
        )
    }
}

// ── 回合记录（对齐 Flutter _TurnBlock：无卡片容器） ───────────────────

/** P1-10：结构化回合块（读 [StructuredTurn.eventsJson] 事件数组渲染事件行，排版同文本 [TurnBlock]；
 *  对齐 Flutter battle_detail_page 读 battle_turns.eventsJson → BattleEventTile 的逐事件回放路径）。
 *  差异记录：无最终状态快照做 ID→名反查，事件行以 payload 要点文本呈现（参考端含名字反查组件）。 */
@Composable
private fun StructuredTurnBlock(turnNumber: Int, eventsJson: String, detailed: Boolean = false) {
    Column(modifier = Modifier.fillMaxWidth()) {
        Text(
            text = "回合 $turnNumber",
            fontSize = Tokens.Text.BodySecondarySize,
            fontWeight = FontWeight.Bold,
            color = LoyThemeColors.TextSecondary,
        )
        Spacer(Modifier.height(Tokens.Spacing.Sm))
        val lines = structuredEventTexts(eventsJson, detailed)
        if (lines.isEmpty()) {
            Text(
                text = if (detailed) "（无关键事件）" else "本回合无行动（细节见详细模式）",
                fontSize = Tokens.Text.CaptionSize,
                color = LoyThemeColors.TextTertiary,
            )
        } else {
            lines.forEachIndexed { index, text ->
                if (index > 0) {
                    Spacer(Modifier.height(Tokens.Spacing.Xs))
                }
                EventLine(text = text)
            }
        }
    }
}

/** events JSON 数组字符串 → 人类可读事件行列表（解析失败/空 → 空列表）。
 *  ADR-388：默认行动视图只保留 [ROUND_ACTION_KINDS]（阶段头/跳伤/状态/特性等细节过滤）；
 *  详细模式保留全部事件。 */
private fun structuredEventTexts(eventsJson: String, detailed: Boolean): List<String> {
    if (eventsJson.isBlank()) return emptyList()
    return try {
        val arr = JSONArray(eventsJson)
        buildList {
            for (i in 0 until arr.length()) {
                val e = arr.optJSONObject(i) ?: continue
                val kind = e.optString("kind")
                if (!detailed && (kind == "phase_start" || kind !in ROUND_ACTION_KINDS)) continue
                structuredEventText(e)?.let { add(it) }
            }
        }
    } catch (_: Exception) {
        emptyList()
    }
}

/** 单个结构化事件（Rust battle_event_to_json：kind + payload 平铺字段 + 可选 phase）→ 展示行。 */
private fun structuredEventText(e: JSONObject): String? {
    val kind = e.optString("kind").ifBlank { return null }
    return when (kind) {
        "phase_start" -> e.optString("phase_label").takeIf { it.isNotBlank() }?.let { "[$it]" }
        "damage" -> buildString {
            append(e.optString("skill_name").ifBlank { "技能" })
            append(" 造成 ")
            append(e.optInt("damage", 0))
            append(" 伤害")
            if (e.optBoolean("crit")) append("（暴击）")
            if (e.optInt("hit_count", 1) > 1) append("（连击${e.optInt("hit_count", 1)}）")
        }
        "faint" -> "精灵 ${e.optString("pet_id")} 倒下了"
        "revive" -> "精灵 ${e.optString("pet_id")} 复活（HP ${e.optInt("hp_after", 0)}）"
        "switch" -> "精灵 ${e.optString("new_pet_id")} 上场了"
        "resonance" -> "触发共鸣魔法（${resonanceTypeLabel(e.optString("resonance_type"))}）"
        "leader_transform" -> "精灵 ${e.optString("pet_id")} 首领化"
        "form_transform" -> "精灵 ${e.optString("pet_id")} 形态转变"
        "status_applied" -> "获得 ${e.optString("status_type")}×${e.optInt("stacks", 1)}"
        "status_tick" -> "${e.optString("status_type")} 造成 ${e.optInt("damage", 0)} 伤害"
        "status_cleared" -> "精灵 ${e.optString("pet_id")} 状态解除"
        "weather_changed" -> "天气变化：${e.optString("weather")}（${e.optInt("turns", 0)} 回合）"
        "mark_applied" -> "获得印记 ${e.optString("mark_type")}×${e.optInt("stacks", 1)}"
        "mark_consumed" -> "消耗印记 ${e.optString("mark_type")}×${e.optInt("stacks", 1)}"
        "stat_stage_changed" -> {
            val delta = e.optInt("delta", 0)
            "精灵 ${e.optString("pet_id")} 的 ${e.optString("stat_name")} ${if (delta >= 0) "+" else ""}$delta"
        }
        "trait_triggered" -> "特性「${e.optString("trait_name")}」触发：${e.optString("effect_brief")}"
        "skill_used" -> "使用了 ${e.optString("skill_name")}"
        else -> kind
    }
}

/** 回合块（对齐 Flutter _TurnBlock：标题「回合 N」+ 逐行事件文本；旧记录回退渲染路径）。 */
@Composable
private fun TurnBlock(
    turnNumber: Int,
    events: List<String>,
) {
    // 无卡片容器（对齐 Flutter _TurnBlock：纯文本标题 + 事件行，保留左侧色条）
    Column(modifier = Modifier.fillMaxWidth()) {
        // 回合标题（对齐 Flutter：13sp bold 次级色纯文本「回合 N」）
        Text(
            text = "回合 $turnNumber",
            fontSize = Tokens.Text.BodySecondarySize,
            fontWeight = FontWeight.Bold,
            color = LoyThemeColors.TextSecondary,
        )

        Spacer(Modifier.height(Tokens.Spacing.Sm))

        // 事件列表
        events.forEachIndexed { index, event ->
            if (index > 0) {
                Spacer(Modifier.height(Tokens.Spacing.Xs))
            }
            EventLine(text = event)
        }
    }
}

/** 空回放占位（对齐 Flutter _TurnsList 空态：movie_filter 图标 + 双行文案，无卡片容器）。 */
@Composable
private fun EmptyTurnsPlaceholder() {
    Column(
        horizontalAlignment = Alignment.CenterHorizontally,
        modifier = Modifier
            .fillMaxWidth()
            .padding(Tokens.Spacing.Xl),
    ) {
        // 图标（对齐 Flutter Icons.movie_filter_outlined 48 + fontTertiary）
        Icon(
            Icons.Outlined.MovieFilter,
            contentDescription = null,
            tint = LoyThemeColors.TextTertiary,
            modifier = Modifier.size(48.dp),
        )
        Spacer(Modifier.height(Tokens.Spacing.Sm))
        Text(
            text = "本对局无回合回放数据",
            style = MaterialTheme.typography.bodyMedium,
            color = LoyThemeColors.TextSecondary,
        )
        Spacer(Modifier.height(Tokens.Spacing.Xs))
        Text(
            text = "（早期对局或本地模拟未落 turns）",
            style = MaterialTheme.typography.bodySmall,
            color = LoyThemeColors.TextTertiary,
        )
    }
}

@Composable
private fun EventLine(text: String) {
    val (leftColor, displayText) = parseEventColor(text)

    Row(
        modifier = Modifier.fillMaxWidth(),
        verticalAlignment = Alignment.Top,
    ) {
        // 左侧色条
        Box(
            modifier = Modifier
                .width(3.dp)
                .height(18.dp)
                .clip(RoundedCornerShape(Tokens.Radius.Sm))
                .background(leftColor),
        )
        Spacer(Modifier.width(Tokens.Spacing.Sm))
        Text(
            text = displayText,
            style = MaterialTheme.typography.bodySmall,
            color = MaterialTheme.colorScheme.onSurface.copy(alpha = 0.85f),
            lineHeight = 18.sp,
            modifier = Modifier.weight(1f),
        )
    }
}

/**
 * 解析事件文本 → (左侧色条颜色, 展示文本)。
 *
 * 匹配规则（与 BattleEventLog.parseEventLine 一致）：
 * 1. 「使用了」→ 技能事件（属性色或橙色）
 * 2. 「换上了」/「换下了」→ 换人事件（蓝色）
 * 3. 「无法战斗」→ 阵亡事件（红色）
 * 4. 「获得了」/「失去了」/状态关键词 → 状态事件（紫色）
 * 5. 其他 → 灰色
 *
 * 战斗语义色取自 Tokens.BattleState（属性 map 经 v1.9 裁定消费 Tokens.Type 莫兰迪属性色；默认橙仍为字面量）。
 */
private fun parseEventColor(text: String): Pair<Color, String> {
    val trimmed = text.trim()
    return when {
        trimmed.contains("使用了") -> {
            val typeColor = extractEventTypeColor(trimmed)
            typeColor to trimmed
        }
        trimmed.contains("换上了") || trimmed.contains("换下了") -> {
            Tokens.BattleState.Info to trimmed
        }
        trimmed.contains("无法战斗") -> {
            Tokens.BattleState.Negative to trimmed
        }
        trimmed.contains("获得了") || trimmed.contains("失去了") ||
            trimmed.contains("中毒") || trimmed.contains("灼烧") ||
            trimmed.contains("冻结") || trimmed.contains("麻痹") ||
            trimmed.contains("寄生") || trimmed.contains("萌化") -> {
            Tokens.BattleState.Poison to trimmed
        }
        else -> Color(0xFF9E9E9E) to trimmed
    }
}

/** 从事件文本中提取属性色（匹配属性关键词）。 */
private fun extractEventTypeColor(text: String): Color {
    // v1.9 裁定：属性色统一消费 Tokens.Type（莫兰迪），此前 Material 饱和色双份漂移已收敛。
    // 键集已对齐 BattleEventLog.extractTypeColor（补齐本版缺失的 土/石；暗 为本版独有键，保留）。
    val typeKeywords = mapOf(
        "火" to Tokens.Type.Fire,
        "水" to Tokens.Type.Water,
        "草" to Tokens.Type.Grass,
        "电" to Tokens.Type.Electric,
        "冰" to Tokens.Type.Ice,
        "翼" to Tokens.Type.Flying,
        "虫" to Tokens.Type.Bug,
        "毒" to Tokens.Type.Poison,
        "土" to Tokens.Type.Ground,
        "石" to Tokens.Type.Ground,
        "机" to Tokens.Type.Machine,
        "萌" to Tokens.Type.Cute,
        "幻" to Tokens.Type.Phantom,
        "武" to Tokens.Type.Fighting,
        "幽" to Tokens.Type.Ghost,
        "恶" to Tokens.Type.Dark,
        "暗" to Tokens.Type.Dark,
        "光" to Tokens.Type.Light,
        "普" to Tokens.Type.Normal,
    )
    for ((keyword, color) in typeKeywords) {
        if (text.contains(keyword)) return color
    }
    return Color(0xFFFF9800) // 默认橙色
}

// ── ADR-296：云端全模式记录详情（其他设备同步来的本地模式局） ──────────────

/**
 * 云端全模式记录详情：摘要 + 双方 6 槽（随机位真实形态 + 「?」）+ 「删除云端记录」。
 *
 * 该记录来自**其他设备**的本机模式（本地 AI / 左右互搏 / 选秀 / 在线），同步不含逐回合；
 * 删除只影响云端副本（本机原盘记录不动），幂等。
 */
@Composable
private fun CloudClientBattleDetailContent(
    record: ClientBattleRecordRow,
    deleting: Boolean,
    deleteError: String?,
    onDelete: () -> Unit,
    listState: LazyListState,
    modifier: Modifier = Modifier,
) {
    val item = remember(record.recordUid) { BattleHistoryMerge.cloudClientRecordToItem(record) }
    val isWin = item.result == "win"
    val isLoss = item.result == "loss"
    val resultColor = when {
        isWin -> LoyThemeColors.Success
        isLoss -> LoyThemeColors.Error
        else -> LoyThemeColors.TextTertiary
    }
    val resultLabel = when {
        isWin -> "胜利"
        isLoss -> "失败"
        else -> "未判定"
    }
    var confirmDelete by remember { mutableStateOf(false) }
    if (confirmDelete) {
        AlertDialog(
            onDismissRequest = { confirmDelete = false },
            title = { Text("删除云端记录") },
            text = { Text("删除这条云端记录？仅影响云端副本，本机原始记录不受影响。") },
            confirmButton = {
                TextButton(onClick = {
                    confirmDelete = false
                    onDelete()
                }) { Text("删除", color = LoyThemeColors.Error) }
            },
            dismissButton = {
                TextButton(onClick = { confirmDelete = false }) { Text("取消") }
            },
        )
    }
    val metaParts = buildList {
        record.rounds?.let { add("回合数：$it") }
        record.platform?.takeIf { it.isNotBlank() }?.let { add("平台：$it") }
        if (record.recordUid.isNotBlank()) add("记录 ID：${record.recordUid}")
    }

    LazyColumn(
        state = listState,
        modifier = modifier.fillMaxSize(),
        contentPadding = PaddingValues(Tokens.Spacing.Md),
        verticalArrangement = Arrangement.spacedBy(Tokens.Spacing.Md),
    ) {
        item(key = "client_info") {
            Column(modifier = Modifier.fillMaxWidth().padding(horizontal = Tokens.Spacing.Lg)) {
                Row(
                    modifier = Modifier.fillMaxWidth(),
                    verticalAlignment = Alignment.CenterVertically,
                ) {
                    Text(
                        text = record.myName?.takeIf { it.isNotBlank() } ?: "我方队伍",
                        style = MaterialTheme.typography.bodyMedium,
                        fontWeight = FontWeight.Bold,
                        modifier = Modifier.weight(1f),
                    )
                    Box(
                        modifier = Modifier
                            .clip(RoundedCornerShape(Tokens.Radius.Md))
                            .background(resultColor.copy(alpha = 0.15f))
                            .padding(horizontal = Tokens.Spacing.Md, vertical = Tokens.Spacing.Xs),
                    ) {
                        Text(
                            text = resultLabel,
                            color = resultColor,
                            fontWeight = FontWeight.Bold,
                            style = MaterialTheme.typography.labelLarge,
                        )
                    }
                    Text(
                        text = record.opponentName?.takeIf { it.isNotBlank() } ?: "对手",
                        style = MaterialTheme.typography.bodyMedium,
                        fontWeight = FontWeight.Bold,
                        textAlign = TextAlign.End,
                        maxLines = 1,
                        overflow = TextOverflow.Ellipsis,
                        modifier = Modifier.weight(1f),
                    )
                }
                Spacer(Modifier.height(Tokens.Spacing.Sm))
                Text(
                    text = modeLabel(item.mode) + "　·　" + metaParts.joinToString("　·　"),
                    style = MaterialTheme.typography.labelMedium,
                    color = LoyThemeColors.TextSecondary,
                )
                Spacer(Modifier.height(Tokens.Spacing.Xs))
                Text(
                    text = "该记录由其他设备同步（全模式记录），不含逐回合回放。",
                    style = MaterialTheme.typography.labelSmall,
                    color = LoyThemeColors.TextTertiary,
                )
            }
        }
        item(key = "client_my_team") { CloudRosterBlock(label = "我方阵容", slots = item.mySlots) }
        item(key = "client_enemy_team") { CloudRosterBlock(label = "对手阵容", slots = item.oppSlots) }
        if (deleteError != null) {
            item(key = "client_delete_error") {
                Text(
                    text = deleteError,
                    style = MaterialTheme.typography.labelMedium,
                    color = LoyThemeColors.Error,
                    modifier = Modifier.padding(horizontal = Tokens.Spacing.Lg),
                )
            }
        }
        item(key = "client_delete") {
            Row(modifier = Modifier.fillMaxWidth().padding(horizontal = Tokens.Spacing.Lg)) {
                OutlinedButton(
                    onClick = { confirmDelete = true },
                    enabled = !deleting,
                    colors = ButtonDefaults.outlinedButtonColors(contentColor = LoyThemeColors.Error),
                ) {
                    Text(if (deleting) "删除中…" else "删除云端记录")
                }
            }
        }
        item(key = "bottom_spacer") { Spacer(Modifier.height(Tokens.Spacing.Md)) }
    }
}

// ── ADR-293：云端对局详情（本机无记录时） ───────────────────────────────

/**
 * 云端对局详情——三端共享的助手实战局（`GET /pvp-battle-records/mine/{battleId}`）。
 *
 * 展示范围 = 云端读面已有字段：结果 / 对手 / 回合数 / 时长 / 平台 / 对局 id + 双方 6 槽名单
 * （随机位 = 真实形态 + 左上「?」）。**不伪造逐回合**：云端记录不含回放，页面显式说明。
 */
@Composable
private fun CloudBattleDetailContent(
    record: CloudBattleRecord,
    replayFacts: TruthReplayFacts?,
    replayFactsLoading: Boolean,
    listState: LazyListState,
    modifier: Modifier = Modifier,
) {
    val isWin = record.outcome == "win"
    val isLoss = record.outcome == "loss"
    val resultColor = when {
        isWin -> LoyThemeColors.Success
        isLoss -> LoyThemeColors.Error
        else -> LoyThemeColors.TextTertiary
    }
    val resultLabel = when {
        isWin -> "胜利"
        isLoss -> "失败"
        else -> "未判定"
    }
    val mySlots = remember(record.recordId) { BattleHistoryMerge.slotsFromCloudPets(record.pets, "my") }
    val enemySlots = remember(record.recordId) { BattleHistoryMerge.slotsFromCloudPets(record.pets, "enemy") }
    val metaParts = buildList {
        record.rounds?.let { add("回合数：$it") }
        record.seconds?.let { add("时长（秒）：$it") }
        record.platform?.takeIf { it.isNotBlank() }?.let { add("平台：$it") }
        if (record.battleId.isNotBlank()) add("对局 ID：${record.battleId}")
    }

    LazyColumn(
        state = listState,
        modifier = modifier.fillMaxSize(),
        contentPadding = PaddingValues(Tokens.Spacing.Md),
        verticalArrangement = Arrangement.spacedBy(Tokens.Spacing.Md),
    ) {
        item(key = "cloud_info") {
            Column(modifier = Modifier.fillMaxWidth().padding(horizontal = Tokens.Spacing.Lg)) {
                Row(
                    modifier = Modifier.fillMaxWidth(),
                    verticalAlignment = Alignment.CenterVertically,
                ) {
                    Text(
                        text = "我方队伍",
                        style = MaterialTheme.typography.bodyMedium,
                        fontWeight = FontWeight.Bold,
                        modifier = Modifier.weight(1f),
                    )
                    Box(
                        modifier = Modifier
                            .clip(RoundedCornerShape(Tokens.Radius.Md))
                            .background(resultColor.copy(alpha = 0.15f))
                            .padding(horizontal = Tokens.Spacing.Md, vertical = Tokens.Spacing.Xs),
                    ) {
                        Text(
                            text = resultLabel,
                            color = resultColor,
                            fontWeight = FontWeight.Bold,
                            style = MaterialTheme.typography.labelLarge,
                        )
                    }
                    Text(
                        text = record.opponentName?.takeIf { it.isNotBlank() } ?: "对手",
                        style = MaterialTheme.typography.bodyMedium,
                        fontWeight = FontWeight.Bold,
                        textAlign = TextAlign.End,
                        maxLines = 1,
                        overflow = TextOverflow.Ellipsis,
                        modifier = Modifier.weight(1f),
                    )
                }
                Spacer(Modifier.height(Tokens.Spacing.Sm))
                Text(
                    text = metaParts.joinToString("　·　"),
                    style = MaterialTheme.typography.labelMedium,
                    color = LoyThemeColors.TextSecondary,
                )
                if (record.attributionStatus == "spectate_confirmed") {
                    Text(
                        text = "本局为观战记录",
                        style = MaterialTheme.typography.labelSmall,
                        color = LoyThemeColors.TextTertiary,
                    )
                }
                Spacer(Modifier.height(Tokens.Spacing.Xs))
                Text(
                    // ADR-333：云端局现在**可以**回放（真值事实）；旧局/非协议局仍会显式空态。
                    text = "该记录来自云端（各端共享）；回放基于协议事实（逐回合在场/HP/阵亡）。",
                    style = MaterialTheme.typography.labelSmall,
                    color = LoyThemeColors.TextTertiary,
                )
            }
        }
        item(key = "cloud_header_divider") {
            Divider(thickness = 1.dp, color = LoyThemeColors.Divider)
        }
        // ADR-343：双方段位（均为开局前快照，2026-11-14 用户裁定；无 f22 ⇒ 整块不渲染）
        record.ranks?.let { ranks ->
            item(key = "cloud_ranks") {
                Column(modifier = Modifier.fillMaxWidth().padding(horizontal = Tokens.Spacing.Lg)) {
                    CloudRankRow(label = "我方", side = ranks.my)
                    ranks.opponent?.let { CloudRankRow(label = "对手", side = it) }
                }
            }
        }
        item(key = "cloud_my_team") {
            CloudRosterBlock(label = "我方阵容", slots = mySlots)
        }
        item(key = "cloud_enemy_team") {
            CloudRosterBlock(label = "对手阵容", slots = enemySlots)
        }
        item(key = "cloud_truth_replay") {
            TruthReplaySection(
                record = record,
                facts = replayFacts,
                loading = replayFactsLoading,
                modifier = Modifier.padding(horizontal = Tokens.Spacing.Lg),
            )
        }
        item(key = "bottom_spacer") {
            Spacer(Modifier.height(Tokens.Spacing.Md))
        }
    }
}

/** ADR-343：详情页单侧段位行（文案与列表同源 [rankLineText]）。 */
@Composable
private fun CloudRankRow(label: String, side: CloudBattleRankSide) {
    Row(
        modifier = Modifier.fillMaxWidth().padding(vertical = 2.dp),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        Text(
            text = label,
            style = MaterialTheme.typography.labelMedium,
            color = LoyThemeColors.TextTertiary,
            modifier = Modifier.width(40.dp),
        )
        Text(
            text = rankLineText(side),
            style = MaterialTheme.typography.bodySmall,
            modifier = Modifier.weight(1f),
        )
        Text(
            text = if (side.source == "pre_settle") "赛前" else "赛后",
            style = MaterialTheme.typography.labelSmall,
            color = LoyThemeColors.TextTertiary,
        )
    }
}

/** 云端名单一行（6 槽；空槽虚线、随机位真实形态 + 「?」角标）。 */
@Composable
private fun CloudRosterBlock(label: String, slots: List<com.loyshowdown.core.data.repository.BattleSlotView?>) {
    Column(modifier = Modifier.fillMaxWidth().padding(horizontal = Tokens.Spacing.Lg)) {
        Text(
            text = label,
            style = MaterialTheme.typography.labelMedium,
            color = LoyThemeColors.TextSecondary,
        )
        Spacer(Modifier.height(Tokens.Spacing.Sm))
        Row(verticalAlignment = Alignment.CenterVertically) {
            repeat(6) { i ->
                Box(
                    modifier = Modifier
                        .padding(end = if (i < 5) 6.dp else 0.dp)
                        .size(34.dp),
                    contentAlignment = Alignment.Center,
                ) {
                    BattleSlotCell(slots.getOrNull(i))
                }
            }
        }
    }
}

/** 回合记录「行动/详细」切换 chip（ADR-388；默认行动视图）。 */
@Composable
private fun DetailTurnsModeTab(label: String, selected: Boolean, onClick: () -> Unit) {
    Text(
        text = label,
        fontSize = 11.sp,
        fontWeight = FontWeight.Bold,
        color = if (selected) LoyThemeColors.Primary else LoyThemeColors.TextTertiary,
        modifier = Modifier
            .clip(RoundedCornerShape(Tokens.Radius.Sm))
            .background(if (selected) LoyThemeColors.Primary.copy(alpha = 0.12f) else Color.Transparent)
            .clickable(onClick = onClick)
            .padding(horizontal = Tokens.Spacing.Sm, vertical = Tokens.Spacing.Chip),
    )
}
