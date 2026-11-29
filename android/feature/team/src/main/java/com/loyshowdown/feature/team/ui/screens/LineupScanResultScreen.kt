package com.loyshowdown.feature.team.ui.screens

import com.loyshowdown.core.ui.theme.LoyThemeColors
import com.loyshowdown.core.ui.theme.Tokens

import android.net.Uri
import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.LazyListState
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.lazy.itemsIndexed
import androidx.compose.foundation.lazy.rememberLazyListState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.filled.ArrowBack
import androidx.compose.material.icons.filled.CheckCircle
import androidx.compose.material.icons.filled.Error
import androidx.compose.material.icons.filled.FileDownload
import androidx.compose.material.icons.filled.Warning
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.shadow
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.hilt.navigation.compose.hiltViewModel
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import androidx.navigation.NavController
import com.loyshowdown.core.data.model.DecodedLineup
import com.loyshowdown.core.data.model.DecodedPetInfo
import com.loyshowdown.core.data.model.LineupRecognizerResult
import com.loyshowdown.core.data.model.RecognizedPetSlot
import com.loyshowdown.core.ui.components.BackToTopFab
import com.loyshowdown.core.ui.components.TypeIcon
import com.loyshowdown.core.ui.components.TypeIconWithLabel
import com.loyshowdown.feature.team.viewmodel.LineupScanResultViewModel
import kotlinx.coroutines.launch
import com.loyshowdown.core.ui.components.HarmonyTopBar
import com.loyshowdown.core.ui.components.SkeletonListRows
import com.loyshowdown.core.ui.components.loyCardShadow

/**
 * 阵容扫描结果页 — 显示扫描到的阵容详情。
 *
 * 双模式（P0-4 阶段四）：
 * - **阵容码模式**：入参 [code]，经 [LineupScanResultViewModel.decodeCode] 解码，展示解码列表。
 * - **图片识别模式**：入参 [result]（Rust `lineup_recognizer::recognize()` 输出 JSON），经
 *   [LineupScanResultViewModel.loadRecognitionResult] 反序列化，展示识别槽位（slot 卡片 + 状态）。
 *
 * Phase 3（2026-08-15）：基础骨架，后续接入映射检测 + 自动修复。
 * Phase 4（2026-09-01）：新增图片识别结果展示分支（对应 P0-4 阶段四 `result_screen`）。
 * 对应 Flutter: lineup_scan_result_page
 *
 * ✅ 符合 L1-003（UI 仅渲染，识别解析在 VM）、L2-007（StateFlow 单向数据流）、L2-017（非阻塞协程）
 */
@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun LineupScanResultScreen(
    code: String,
    result: String? = null,
    navController: NavController,
    scanResultViewModel: LineupScanResultViewModel = hiltViewModel(),
) {
    val uiState by scanResultViewModel.uiState.collectAsStateWithLifecycle()
    val snackbarHostState = remember { SnackbarHostState() }
    val scope = rememberCoroutineScope()
    // 结果列表滚动状态（在此提升，供回到顶部浮球判定显隐；两模式分支共用）。
    val listState = rememberLazyListState()

    LaunchedEffect(code, result) {
        if (!result.isNullOrBlank()) {
            scanResultViewModel.loadRecognitionResult(result)
        } else {
            scanResultViewModel.decodeCode(code)
        }
    }

    Scaffold(
        topBar = {
            HarmonyTopBar(
                title = { Text("扫描结果") },
                navigationIcon = {
                    IconButton(onClick = { navController.popBackStack() }) {
                        Icon(Icons.AutoMirrored.Filled.ArrowBack, contentDescription = "返回")
                    }
                },
            )
        },
        snackbarHost = { SnackbarHost(snackbarHostState) },
        floatingActionButton = {
            // 回到顶部（滚动超过一屏显示，公共组件 BackToTopFab）
            BackToTopFab(listState = listState)
        },
    ) { innerPadding ->
        Column(
            modifier = Modifier
                .fillMaxSize()
                .padding(innerPadding)
                .padding(Tokens.Spacing.Lg),
        ) {
            // 加载状态
            if (uiState.isLoading) {
                SkeletonListRows(modifier = Modifier.fillMaxSize())
            } else {
                val recognized = uiState.recognized
                val decoded = uiState.decoded
                val error = uiState.error

                when {
                    // 图片识别模式（P0-4 阶段四）：底部「确认导入阵容」→ TeamEdit 预填充（P0-5）。
                    recognized != null -> RecognizedResultContent(
                        result = recognized,
                        listState = listState,
                        onConfirm = {
                            // P0-5：携带识别结果 JSON 进编辑页，popUpTo 清掉扫描中间页，
                            // 对齐 Flutter 确认后 push TeamEditPage。
                            // B2（2026-10-27）：popUpTo 自弹（inclusive）——原 "team_list" 是无
                            // 真实入口的死路由；现入口 = 队伍 Tab（party → lineup_scan），
                            // 弹掉扫描页后栈为 party → teams，两个入口都正确。
                            navController.navigate("teams?scanResult=${Uri.encode(recognized.toJson())}") {
                                popUpTo("lineup_scan") { inclusive = true }
                            }
                        },
                    )
                    // 阵容码模式
                    decoded != null -> DecodedResultContent(
                        decoded = decoded,
                        listState = listState,
                        onPetClick = { pet ->
                            scope.launch {
                                // 修复：扫描结果导航 baseConfId→本地 buildId。
                                // 先反查本地精灵并落库得到真实 buildId，反查失败提示不导航。
                                val buildId = scanResultViewModel.saveDecodedPet(pet)
                                if (buildId != null) {
                                    navController.navigate("pet_build_detail/$buildId")
                                } else {
                                    snackbarHostState.showSnackbar("未找到该精灵的本地数据")
                                }
                            }
                        },
                    )
                    // 两种模式均失败
                    else -> ResultStatusCard(
                        tint = LoyThemeColors.Error,
                        icon = Icons.Filled.Error,
                        title = "解析失败",
                        detail = error,
                    )
                }
            }
        }
    }
}

// ── 阵容码模式：状态卡 + 解码精灵列表 ──

@Composable
private fun DecodedResultContent(
    decoded: DecodedLineup,
    listState: LazyListState,
    onPetClick: (DecodedPetInfo) -> Unit,
) {
    ResultStatusCard(
        tint = LoyThemeColors.Success,
        icon = Icons.Filled.CheckCircle,
        title = "解码成功",
        detail = "版本: v${decoded.version} | 精灵数: ${decoded.petNum}",
    )

    Spacer(modifier = Modifier.height(Tokens.Spacing.Lg))

    // 分区标题：16sp Bold fontPrimary（对齐 Flutter「精灵配置」16 bold fontPrimary）
    Text(
        "精灵列表（${decoded.pets.size} 只）",
        style = MaterialTheme.typography.titleMedium,
        fontWeight = FontWeight.Bold,
        color = LoyThemeColors.TextPrimary,
    )

    Spacer(modifier = Modifier.height(Tokens.Spacing.Sm))

    LazyColumn(
        state = listState,
        verticalArrangement = Arrangement.spacedBy(Tokens.Spacing.Sm),
    ) {
        // ADR-063 D5（2026-09-25）：改用 itemsIndexed 位置 key。原复合内容 key
        // （baseConfId-bloodId-natureId）在「同名多精灵」（好友对战 4×同精灵，
        // CORR-RECOG-003 场景）下必撞重复 key 抛 IllegalArgumentException；
        // 解码列表在一次解码内静态，位置即稳定标识。原注释所称 pet.id 不存在
        // （DecodedPetInfo 无 id 字段）。
        itemsIndexed(decoded.pets, key = { index, _ -> "decoded_pet_$index" }) { _, pet ->
            PetResultCard(
                pet = pet,
                onClick = { onPetClick(pet) },
            )
        }
    }
}

// ── 图片识别模式：状态卡 + 队伍信息 + 识别 slot 列表 ──

@Composable
private fun ColumnScope.RecognizedResultContent(
    result: LineupRecognizerResult,
    listState: LazyListState,
    onConfirm: () -> Unit,
) {
    val tint = statusTint(result.overallStatus)
    ResultStatusCard(
        tint = tint,
        icon = statusIcon(result.overallStatus),
        title = statusLabel(result.overallStatus),
        detail = buildRecognizedSummary(result),
    )

    Spacer(modifier = Modifier.height(Tokens.Spacing.Lg))

    val recognizedCount = result.slots.count { it.status == "recognized" || it.status == "partial" }
    Text(
        "精灵列表（$recognizedCount 只）",
        style = MaterialTheme.typography.titleMedium,
        fontWeight = FontWeight.Bold,
        color = LoyThemeColors.TextPrimary,
    )

    Spacer(modifier = Modifier.height(Tokens.Spacing.Sm))

    if (result.warnings.isNotEmpty()) {
        Text(
            result.warnings.joinToString("\n"),
            style = MaterialTheme.typography.bodySmall,
            color = LoyThemeColors.Warning,
        )
        Spacer(modifier = Modifier.height(Tokens.Spacing.Sm))
    }

    LazyColumn(
        state = listState,
        modifier = Modifier.weight(1f),
        verticalArrangement = Arrangement.spacedBy(Tokens.Spacing.Sm),
    ) {
        items(result.slots, key = { it.slotIndex }) { slot ->
            RecognizedSlotCard(slot = slot)
        }
    }

    Spacer(modifier = Modifier.height(Tokens.Spacing.Lg))

    // ── 确认导入阵容按钮（P0-5，2026-09-01，对齐 Flutter 底部 FilledButton「确认导入阵容」）──
    // 点击后由 onConfirm 携带识别结果 JSON 跳编辑页静默预填（识别结果页已展示过明细，
    // 此处不再二次确认）。未识别到任何精灵时禁用（导入空阵容无意义）。
    Button(
        onClick = onConfirm,
        enabled = recognizedCount > 0,
        modifier = Modifier
            .fillMaxWidth()
            .height(48.dp),
        shape = RoundedCornerShape(Tokens.Radius.Pill),
    ) {
        Icon(Icons.Default.FileDownload, contentDescription = null, modifier = Modifier.size(20.dp))
        Spacer(modifier = Modifier.width(Tokens.Spacing.Sm))
        Text("确认导入阵容")
    }
}

/** 识别结果顶部概览：队伍名 / 共鸣魔法 / 槽位计数。 */
private fun buildRecognizedSummary(result: LineupRecognizerResult): String {
    val parts = mutableListOf<String>()
    result.teamName?.takeIf { it.isNotBlank() }?.let { parts.add("队伍：$it") }
    result.resonanceMagic?.let { parts.add("共鸣：${it.name}") }
    if (parts.isNotEmpty()) parts.add("${result.slots.size} 槽位")
    return parts.joinToString(" · ").ifBlank { "${result.slots.size} 槽位" }
}

// ── 识别槽位卡片 ──

@Composable
private fun RecognizedSlotCard(slot: RecognizedPetSlot) {
    val tint = statusTint(slot.status)
    Card(
        // HarmonyUtilityCard 模式：白底 16dp 圆角 + 右下中性阴影 + 0 elevation（对齐 Flutter 槽位卡片）
        elevation = CardDefaults.cardElevation(defaultElevation = 0.dp),
        modifier = Modifier
            .fillMaxWidth()
            .loyCardShadow(RoundedCornerShape(Tokens.Radius.Xl)),
        shape = RoundedCornerShape(Tokens.Radius.Xl),
    ) {
        Column(modifier = Modifier.padding(Tokens.Spacing.Md)) {
            Row(
                modifier = Modifier.fillMaxWidth(),
                horizontalArrangement = Arrangement.SpaceBetween,
                verticalAlignment = Alignment.CenterVertically,
            ) {
                Text(
                    "槽位 ${slot.slotIndex + 1}",
                    style = MaterialTheme.typography.titleSmall,
                    fontWeight = FontWeight.Bold,
                    color = LoyThemeColors.TextPrimary,
                )
                Text(
                    statusLabel(slot.status),
                    style = MaterialTheme.typography.labelSmall,
                    fontWeight = FontWeight.SemiBold,
                    color = tint,
                )
            }

            Spacer(modifier = Modifier.height(Tokens.Spacing.Xs))

            val petName = slot.recognizedPetName
            Text(
                petName ?: "未识别到精灵",
                style = MaterialTheme.typography.bodyLarge,
                fontWeight = FontWeight.Medium,
                color = if (petName != null) LoyThemeColors.TextPrimary else LoyThemeColors.TextSecondary,
            )

            if (slot.formMatchConfidence > 0.0) {
                Text(
                    "形态匹配度：${formatConfidence(slot.formMatchConfidence)}",
                    style = MaterialTheme.typography.bodySmall,
                    color = LoyThemeColors.TextSecondary,
                )
            }

            slot.form?.let { form ->
                val formLabel = listOf(form.petName, form.formName)
                    .filter { it.isNotBlank() }
                    .joinToString(" ")
                    .ifBlank { null }
                if (!formLabel.isNullOrBlank()) {
                    Spacer(modifier = Modifier.height(Tokens.Spacing.Xs))
                    Text(
                        "形态：$formLabel",
                        style = MaterialTheme.typography.bodySmall,
                        color = LoyThemeColors.TextSecondary,
                    )
                }
            }

            if (slot.types.isNotEmpty()) {
                Spacer(modifier = Modifier.height(Tokens.Spacing.Xs))
                Row(horizontalArrangement = Arrangement.spacedBy(Tokens.Spacing.Sm)) {
                    slot.types.forEach { type -> TypeIconWithLabel(type = type) }
                }
            }

            slot.nature?.let { nature ->
                Spacer(modifier = Modifier.height(Tokens.Spacing.Xs))
                Text(
                    "性格：${nature.name}${nature.modifier?.let { " $it" } ?: ""}",
                    style = MaterialTheme.typography.bodySmall,
                    color = LoyThemeColors.TextSecondary,
                )
            }

            slot.ivs?.let { ivs ->
                Spacer(modifier = Modifier.height(Tokens.Spacing.Xs))
                Text(
                    "个体值：HP ${ivs.hp} · 攻 ${ivs.attack} · 魔攻 ${ivs.magicAttack} · 防 ${ivs.defense} · 魔防 ${ivs.magicDefense} · 速 ${ivs.speed}",
                    style = MaterialTheme.typography.bodySmall,
                    color = LoyThemeColors.TextSecondary,
                )
            }

            slot.bloodline?.let { bloodline ->
                Spacer(modifier = Modifier.height(Tokens.Spacing.Xs))
                val type = bloodline.bloodlineType ?: bloodline.elementType
                Text(
                    "血脉：${bloodline.label}${type?.let { "（$it）" } ?: ""}",
                    style = MaterialTheme.typography.bodySmall,
                    color = LoyThemeColors.TextSecondary,
                )
            }

            if (slot.skills.isNotEmpty()) {
                Spacer(modifier = Modifier.height(Tokens.Spacing.Xs))
                Text(
                    "技能：${slot.skills.map { it.recognizedName ?: "?" }.joinToString("、")}",
                    style = MaterialTheme.typography.bodySmall,
                    color = LoyThemeColors.TextSecondary,
                )
            }

            if (slot.warnings.isNotEmpty()) {
                Spacer(modifier = Modifier.height(Tokens.Spacing.Xs))
                Text(
                    slot.warnings.joinToString("\n"),
                    style = MaterialTheme.typography.bodySmall,
                    color = LoyThemeColors.Warning,
                )
            }
        }
    }
}

// ── 通用状态卡 ──

/**
 * 结果状态概览卡（对齐 Flutter `_buildSummaryCard`）：状态色 8% 淡底 + 20% 边框 + icon + 标题。
 */
@Composable
private fun ResultStatusCard(
    tint: Color,
    icon: ImageVector,
    title: String,
    detail: String?,
) {
    Card(
        elevation = CardDefaults.cardElevation(defaultElevation = 0.dp),
        modifier = Modifier
            .fillMaxWidth()
            .loyCardShadow(RoundedCornerShape(Tokens.Radius.Xl)),
        shape = RoundedCornerShape(Tokens.Radius.Xl),
        colors = CardDefaults.cardColors(
            containerColor = tint.copy(alpha = 0.08f),
        ),
        border = BorderStroke(1.dp, tint.copy(alpha = 0.2f)),
    ) {
        Row(
            modifier = Modifier.padding(Tokens.Spacing.Lg),
            verticalAlignment = Alignment.CenterVertically,
        ) {
            Icon(
                icon,
                contentDescription = null,
                tint = tint,
            )
            Spacer(modifier = Modifier.width(Tokens.Spacing.Md))
            Column {
                Text(
                    title,
                    style = MaterialTheme.typography.titleMedium,
                    fontWeight = FontWeight.SemiBold,
                    color = tint,
                )
                if (detail != null) {
                    Text(
                        detail,
                        style = MaterialTheme.typography.bodySmall,
                        color = LoyThemeColors.TextSecondary,
                    )
                }
            }
        }
    }
}

// ── 状态色 / 文案 / 图标映射（识别结果 status：recognized / partial / failed） ──
// 主题感知取色须在组合期，函数标 @Composable（2026-09-25）。

@Composable
private fun statusTint(status: String): Color = when (status) {
    "recognized" -> LoyThemeColors.Success
    "partial" -> LoyThemeColors.Warning
    else -> LoyThemeColors.Error
}

private fun statusLabel(status: String): String = when (status) {
    "recognized" -> "识别成功"
    "partial" -> "部分识别"
    else -> "识别失败"
}

private fun statusIcon(status: String): ImageVector = when (status) {
    "recognized" -> Icons.Filled.CheckCircle
    "partial" -> Icons.Filled.Warning
    else -> Icons.Filled.Error
}

/** 形态匹配置信度（0..1）→ 百分比整数。 */
private fun formatConfidence(value: Double): String = "${(value * 100).toInt()}%"

@Composable
private fun PetResultCard(
    pet: DecodedPetInfo,
    onClick: () -> Unit,
) {
    Card(
        // HarmonyUtilityCard 模式：白底 16dp 圆角 + 右下中性阴影 + 0 elevation（对齐 Flutter 槽位卡片）
        elevation = CardDefaults.cardElevation(defaultElevation = 0.dp),
        modifier = Modifier
            .fillMaxWidth()
            .loyCardShadow(RoundedCornerShape(Tokens.Radius.Xl)),
        shape = RoundedCornerShape(Tokens.Radius.Xl),
        onClick = onClick,
    ) {
        Column(modifier = Modifier.padding(Tokens.Spacing.Md)) {
            Row(
                modifier = Modifier.fillMaxWidth(),
                horizontalArrangement = Arrangement.SpaceBetween,
            ) {
                Text(
                    "图鉴号 #${pet.baseConfId}",
                    style = MaterialTheme.typography.titleSmall,
                    fontWeight = FontWeight.Bold,
                )
            }
            Spacer(modifier = Modifier.height(Tokens.Spacing.Xs))
            Text(
                "血脉: ${pet.bloodId} | 性格: ${pet.natureId}",
                style = MaterialTheme.typography.bodySmall,
                color = MaterialTheme.colorScheme.onSurfaceVariant,
            )
            if (pet.skillIds.isNotEmpty()) {
                Spacer(modifier = Modifier.height(Tokens.Spacing.Xs))
                Text(
                    "技能: ${pet.skillIds.joinToString("、")}",
                    style = MaterialTheme.typography.bodySmall,
                )
            }
        }
    }
}
