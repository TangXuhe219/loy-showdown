package com.loyshowdown.feature.battleui

import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.filled.ArrowBack
import androidx.compose.material3.Button
import androidx.compose.material3.ButtonDefaults
import androidx.compose.material3.Card
import androidx.compose.material3.CardDefaults
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.Scaffold
import androidx.compose.material3.SnackbarHost
import androidx.compose.material3.SnackbarHostState
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.hilt.navigation.compose.hiltViewModel
import androidx.navigation.NavController
import com.loyshowdown.core.data.api.DraftLivePickDto
import com.loyshowdown.core.data.model.BallType
import com.loyshowdown.core.ui.components.HarmonyTopBar
import com.loyshowdown.core.ui.components.PetSelectSheet
import com.loyshowdown.core.ui.components.ResonanceMagicPill
import com.loyshowdown.core.ui.theme.LoyThemeColors
import com.loyshowdown.core.ui.theme.Tokens

/**
 * 3v3 选秀征召页（2026-10-15 二次拍板流程；Web DraftLivePage 同构）。
 *
 * 分轮同步盲选（双方同时提交，交齐同步揭示）→ ban 段（R2 后）→ 配装段双盲
 * → 「进入对战」移交 online_battle 直连（首发不互告）。配置卡复用
 * [PetConfigCard]（[DraftConfigController] 控制面，与选秀 PvE 同一份实现）。
 *
 * ✅ 符合 L1-003（UI 仅渲染，业务在 DraftLiveViewModel）、L2-011（配置卡/
 *    PetSelectSheet/ResonanceMagicPill 全部复用共享组件）
 */
@OptIn(androidx.compose.material3.ExperimentalMaterial3Api::class)
@Composable
fun DraftLiveScreen(
    navController: NavController,
    viewModel: DraftLiveViewModel = hiltViewModel(),
) {
    val uiState by viewModel.uiState.collectAsState()
    val battleRoute by viewModel.battleRoute.collectAsState()
    val snackbarHostState = remember { SnackbarHostState() }
    var pickerOpen by remember { mutableStateOf(false) }

    LaunchedEffect(uiState.message) {
        uiState.message?.let {
            snackbarHostState.showSnackbar(it)
            viewModel.onMessageShown()
        }
    }
    LaunchedEffect(battleRoute) {
        battleRoute?.let {
            navController.navigate(it)
            viewModel.onBattleNavigated()
        }
    }

    Scaffold(
        topBar = {
            HarmonyTopBar(
                title = { Text("3v3 选秀征召") },
                navigationIcon = {
                    IconButton(onClick = { navController.popBackStack() }) {
                        Icon(Icons.AutoMirrored.Filled.ArrowBack, contentDescription = "返回")
                    }
                },
            )
        },
        snackbarHost = { SnackbarHost(snackbarHostState) },
    ) { padding ->
        Column(
            modifier = Modifier
                .fillMaxSize()
                .padding(padding)
                .verticalScroll(rememberScrollState())
                .padding(Tokens.Spacing.Lg),
            verticalArrangement = Arrangement.spacedBy(Tokens.Spacing.Md),
        ) {
            when (uiState.stage) {
                DraftLiveViewModel.Stage.MATCHING -> {
                    Row(verticalAlignment = Alignment.CenterVertically) {
                        CircularProgressIndicator(modifier = Modifier.width(20.dp))
                        Spacer(Modifier.width(Tokens.Spacing.Sm))
                        Text("匹配中…（3v3 选秀 · 纯真人）", fontSize = Tokens.Text.BodySmallSize, color = LoyThemeColors.TextSecondary)
                    }
                }
                DraftLiveViewModel.Stage.ERROR -> {
                    Text(uiState.message ?: "匹配失败", fontSize = Tokens.Text.BodySmallSize, color = LoyThemeColors.Error)
                }
                else -> {
                    // 阶段条 + 倒计时
                    PhaseBar(phase = uiState.phase, deadlineMs = uiState.deadlineMs)
                    // 双方阵容（同步揭示：服务端已裁剪进行中本轮对方内容）
                    TeamColumns(
                        myPicks = uiState.yourPicks,
                        oppPicks = uiState.opponentPicks,
                        myBan = uiState.yourBan,
                        oppBan = uiState.opponentBan,
                    )
                    // 沿用上次配队（2026-10-26）：选人/ban 逐轮自动提交，配装段一次带入
                    if (uiState.reuseActive) {
                        Row(
                            modifier = Modifier
                                .fillMaxWidth()
                                .background(
                                    LoyThemeColors.Primary.copy(alpha = 0.12f),
                                    RoundedCornerShape(Tokens.Radius.Md),
                                )
                                .padding(horizontal = Tokens.Spacing.Md, vertical = Tokens.Spacing.Sm),
                            verticalAlignment = Alignment.CenterVertically,
                        ) {
                            Text(
                                "正在沿用上次配队（已征召 ${uiState.yourPicks.size}/3）",
                                fontSize = Tokens.Text.CaptionSize,
                                color = LoyThemeColors.Primary,
                                modifier = Modifier.weight(1f),
                            )
                            TextButton(onClick = { viewModel.cancelReuse() }) {
                                Text("取消沿用", fontSize = Tokens.Text.CaptionSize, color = LoyThemeColors.Primary)
                            }
                        }
                    } else if (uiState.reuseAvailable && !uiState.youSubmitted && uiState.phase != "done") {
                        OutlinedButton(
                            onClick = { viewModel.reuseLastTeam() },
                            enabled = !uiState.busy,
                            shape = RoundedCornerShape(Tokens.Radius.Full),
                            modifier = Modifier.fillMaxWidth(),
                        ) {
                            Text(
                                "沿用上次配队",
                                fontSize = Tokens.Text.CaptionSize,
                                fontWeight = FontWeight.SemiBold,
                                color = LoyThemeColors.Primary,
                            )
                        }
                        Text(
                            "将自动提交上次的选人与 Ban；配装段只代入不提交，可随时取消",
                            fontSize = Tokens.Text.TinySize,
                            color = LoyThemeColors.TextTertiary,
                        )
                    }
                    when (uiState.phase) {
                        "pick1", "pick2", "pick3", "ban" -> {
                            if (uiState.youSubmitted) {
                                Text(
                                    "已提交 · 等待对方…",
                                    fontSize = Tokens.Text.CaptionSize,
                                    color = LoyThemeColors.TextSecondary,
                                )
                            } else if (!uiState.reuseActive) {
                                Button(
                                    onClick = { pickerOpen = true },
                                    enabled = !uiState.busy,
                                    shape = RoundedCornerShape(Tokens.Radius.Full),
                                    colors = ButtonDefaults.buttonColors(containerColor = LoyThemeColors.Primary),
                                ) {
                                    Text(
                                        if (uiState.phase == "ban") "禁用一只"
                                        else "选择第 ${uiState.yourPicks.size + 1} 只",
                                    )
                                }
                                Text(
                                    if (uiState.phase == "ban") "从剩余池禁用；已出场不可禁"
                                    else "同链唯一；被禁链不可选",
                                    fontSize = Tokens.Text.TinySize,
                                    color = LoyThemeColors.TextTertiary,
                                )
                            }
                        }
                        "config" -> {
                            Text(
                                "配装双盲：技能/性格/个体/咕噜球/共鸣魔法只对自己可见，对局内才揭示",
                                fontSize = Tokens.Text.TinySize,
                                color = LoyThemeColors.TextTertiary,
                            )
                            Row(verticalAlignment = Alignment.CenterVertically) {
                                Text("共鸣魔法", fontSize = Tokens.Text.CaptionSize, color = LoyThemeColors.TextSecondary)
                                Spacer(Modifier.width(Tokens.Spacing.Sm))
                                ResonanceMagicPill(
                                    selected = uiState.resonanceMagics.find { it.itemId == uiState.magicItemId },
                                    magics = uiState.resonanceMagics,
                                    onSelect = viewModel::setMagic,
                                )
                            }
                            uiState.configs.forEachIndexed { i, cfg ->
                                val pick = uiState.yourPicks.getOrNull(i) ?: return@forEachIndexed
                                val form = viewModel.formOfUid(cfg.formUid)
                                    ?: viewModel.formOfUid(pick.formUid)
                                    ?: return@forEachIndexed
                                PetConfigCard(
                                    index = i,
                                    pickedForm = form,
                                    config = cfg,
                                    viewModel = viewModel,
                                )
                            }
                            if (uiState.youSubmitted) {
                                Text("已提交 · 等待对方…", fontSize = Tokens.Text.CaptionSize, color = LoyThemeColors.TextSecondary)
                            } else {
                                Button(
                                    onClick = { viewModel.submitConfig() },
                                    enabled = !uiState.busy,
                                    shape = RoundedCornerShape(Tokens.Radius.Full),
                                    colors = ButtonDefaults.buttonColors(containerColor = LoyThemeColors.Primary),
                                    modifier = Modifier.fillMaxWidth(),
                                ) { Text("提交配装") }
                                Text(
                                    "无人操作将按当前配置自动提交（技能为空自动补撞击）",
                                    fontSize = Tokens.Text.TinySize,
                                    color = LoyThemeColors.TextTertiary,
                                )
                            }
                        }
                        "done" -> {
                            Button(
                                onClick = { viewModel.enterBattle() },
                                shape = RoundedCornerShape(Tokens.Radius.Full),
                                colors = ButtonDefaults.buttonColors(containerColor = LoyThemeColors.Primary),
                                modifier = Modifier.fillMaxWidth(),
                            ) { Text("进入对战（首发对局内选定）") }
                        }
                        else -> Unit
                    }
                }
            }
        }
    }

    if (pickerOpen) {
        // 选人/ban 共用候选（剔除被禁链与已出场链；服务端同规则校验）。
        val candidates = viewModel.normalFormsOfAllChains().filter { f ->
            val key = f.familyId.ifBlank { "uid:${f.id}" }
            val banned = listOfNotNull(uiState.yourBan, uiState.opponentBan).toSet()
            val taken = (uiState.yourPicks + uiState.opponentPicks).map {
                it.familyId
            }.toSet()
            if (uiState.phase == "ban") key !in banned && key !in taken
            else key !in banned && key !in uiState.yourPicks.map { it.familyId }.toSet()
        }
        PetSelectSheet(
            pets = candidates,
            onDismiss = { pickerOpen = false },
            onSelect = { formUid ->
                pickerOpen = false
                val f = viewModel.formOfUid(formUid) ?: return@PetSelectSheet
                val pick = DraftLivePickDto(
                    formUid = f.id,
                    name = f.petName,
                    familyId = f.familyId.ifBlank { "uid:${f.id}" },
                )
                if (uiState.phase == "ban") viewModel.submitBan(pick.familyId)
                else viewModel.submitPick(pick)
            },
        )
    }
}

/** 阶段条 + 倒计时（服务端权威截止；本地只展示）。 */
@Composable
private fun PhaseBar(phase: String, deadlineMs: Long) {
    var now by remember { mutableStateOf(System.currentTimeMillis()) }
    LaunchedEffect(Unit) {
        while (true) {
            kotlinx.coroutines.delay(1_000)
            now = System.currentTimeMillis()
        }
    }
    val sec = ((deadlineMs - now).coerceAtLeast(0) / 1000).toInt()
    val label = when (phase) {
        "pick1" -> "第 1 轮选人"
        "pick2" -> "第 2 轮选人"
        "ban" -> "禁用"
        "pick3" -> "第 3 轮选人"
        "config" -> "配装（双盲）"
        else -> "完成"
    }
    Row(verticalAlignment = Alignment.CenterVertically) {
        Text(label, fontSize = Tokens.Text.TitleSmallSize, fontWeight = FontWeight.SemiBold, color = LoyThemeColors.TextPrimary)
        Spacer(Modifier.weight(1f))
        Text(
            "剩余 ${sec}s",
            fontSize = Tokens.Text.CaptionSize,
            color = if (sec <= 5) LoyThemeColors.Error else LoyThemeColors.TextSecondary,
        )
    }
}

/** 双方阵容列（同步揭示结果）。 */
@Composable
private fun TeamColumns(
    myPicks: List<DraftLivePickDto>,
    oppPicks: List<DraftLivePickDto>,
    myBan: String?,
    oppBan: String?,
) {
    Row(horizontalArrangement = Arrangement.spacedBy(Tokens.Spacing.Md)) {
        PickColumn(title = "我方阵容", picks = myPicks, ban = myBan, modifier = Modifier.weight(1f))
        PickColumn(title = "对方阵容", picks = oppPicks, ban = oppBan, modifier = Modifier.weight(1f))
    }
}

@Composable
private fun PickColumn(title: String, picks: List<DraftLivePickDto>, ban: String?, modifier: Modifier = Modifier) {
    Column(modifier = modifier, verticalArrangement = Arrangement.spacedBy(Tokens.Spacing.Xs)) {
        Text(title, fontSize = Tokens.Text.CaptionSize, color = LoyThemeColors.TextSecondary)
        picks.forEach { p ->
            Card(
                shape = RoundedCornerShape(Tokens.Radius.Md),
                colors = CardDefaults.cardColors(containerColor = LoyThemeColors.Surface),
            ) {
                Text(
                    p.name,
                    fontSize = Tokens.Text.CaptionSize,
                    fontWeight = FontWeight.Medium,
                    color = LoyThemeColors.TextPrimary,
                    maxLines = 1,
                    overflow = TextOverflow.Ellipsis,
                    modifier = Modifier.padding(horizontal = Tokens.Spacing.Sm, vertical = Tokens.Spacing.Xs),
                )
            }
        }
        if (ban != null) {
            Text("已禁用：$ban", fontSize = Tokens.Text.TinySize, color = LoyThemeColors.Error)
        }
        if (picks.isEmpty() && ban == null) {
            Text("—", fontSize = Tokens.Text.TinySize, color = LoyThemeColors.TextTertiary)
        }
    }
}
