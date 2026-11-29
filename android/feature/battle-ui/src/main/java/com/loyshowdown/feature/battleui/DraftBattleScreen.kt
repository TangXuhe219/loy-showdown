package com.loyshowdown.feature.battleui

import android.util.Log
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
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
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.filled.ArrowBack
import androidx.compose.material.icons.filled.Block
import androidx.compose.material3.Button
import androidx.compose.material3.ButtonDefaults
import androidx.compose.material3.Card
import androidx.compose.material3.CardDefaults
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.DropdownMenu
import androidx.compose.material3.DropdownMenuItem
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.FilterChip
import androidx.compose.material3.FilterChipDefaults
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.ModalBottomSheet
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.Scaffold
import androidx.compose.material3.SnackbarHost
import androidx.compose.material3.SnackbarHostState
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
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
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import androidx.navigation.NavController
import com.loyshowdown.core.data.model.BallType
import com.loyshowdown.core.data.model.PetForm
import com.loyshowdown.core.data.model.Skill
import com.loyshowdown.core.data.model.natureOptions
import com.loyshowdown.core.ui.components.BallSelector
import com.loyshowdown.core.ui.components.HarmonyTopBar
import com.loyshowdown.core.ui.components.PetSelectSheet
import com.loyshowdown.core.ui.components.PetSpriteImage
import com.loyshowdown.core.ui.components.ResonanceMagicPill
import com.loyshowdown.core.ui.components.SkeletonDetailPage
import com.loyshowdown.core.ui.components.TypeIcon
import com.loyshowdown.core.ui.theme.LoyThemeColors
import com.loyshowdown.core.ui.theme.Tokens

/**
 * ADR-113 选秀反制人机模式 · 选秀流程页（P4 Android 批，2026-10-14）。
 *
 * 三段向导（交互与契约语义照抄 Web DraftBattlePage，UI 用 Compose 自建）：
 * ① 盲选 3 只（全图鉴 PetSelectSheet；同 familyId 拦截，文案对齐 TeamEditViewModel g2 口径；
 *   锁家族，形态可在配置步切换非首领形态）→ ② ban 2 只（家族级，防重复 ban）→
 * ③ 调 /feature/draft/generate → 揭示（只显示头像/名字/属性，不显示配招——D3 口径）→
 * 反制配置（性格/个体值快捷/血脉/咕噜球/4 技能槽/常见配装一键填入）+ 队伍共鸣魔法 →
 * 选首发 → 难度三档 → 开战（会话载荷入 DraftBattleSessionStore，复用既有 battle 路由开局）。
 *
 * 视觉全部走项目令牌（Tokens / LoyThemeColors，ADR-072 整备后写法；零硬编码色值）。
 *
 * ✅ 符合 L1-003（UI 仅渲染，业务在 ViewModel）、L1-006/0010（3 卡配置列表固定量，
 *    非长列表）、L2-011（复用 PetSelectSheet/PetSpriteImage/TypeIcon/HarmonyTopBar）
 */
@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun DraftBattleScreen(
    navController: NavController,
    viewModel: DraftBattleViewModel = hiltViewModel(),
) {
    val uiState by viewModel.uiState.collectAsStateWithLifecycle()
    val battleRoute by viewModel.battleRoute.collectAsStateWithLifecycle()
    val snackbarHostState = remember { SnackbarHostState() }

    // 一次性提示（拦截/错误文案，对齐 Web toast 行为）。
    LaunchedEffect(uiState.message) {
        uiState.message?.let { msg ->
            snackbarHostState.showSnackbar(msg)
            viewModel.onMessageShown()
        }
    }

    // 开战导航：替换选秀页（对齐匹配页 popUpTo 语义，返回即回 Hub 而非选秀页）。
    LaunchedEffect(battleRoute) {
        battleRoute?.let { route ->
            Log.d("LoyShowdown", "[DraftBattleScreen] 开战导航: $route")
            navController.navigate(route) {
                popUpTo("draft_battle") { inclusive = true }
            }
            viewModel.onBattleNavigated()
        }
    }

    // 盲选 / ban 共用选宠弹窗目标（null = 关闭；复用全端唯一精灵选择组件）。
    var pickerTarget by remember { mutableStateOf<String?>(null) }

    // 满 3 只（盲选）/ 2 只（ban）自动关面板（按 VM 实际状态判定——被同链拦截的
    // 选择不计数，面板保持开启允许换选，对齐 Web pickFamily/banFamily 行为）。
    LaunchedEffect(uiState.picked.size, uiState.bans.size, pickerTarget) {
        val target = pickerTarget ?: return@LaunchedEffect
        val count = if (target == "ban") uiState.bans.size else uiState.picked.size
        val capacity = if (target == "ban") {
            DraftBattleViewModel.DRAFT_BAN_SIZE
        } else {
            DraftBattleViewModel.DRAFT_TEAM_SIZE
        }
        if (count >= capacity) pickerTarget = null
    }

    Scaffold(
        topBar = {
            HarmonyTopBar(
                title = { Text("选秀挑战") },
                navigationIcon = {
                    IconButton(onClick = { navController.popBackStack() }) {
                        Icon(Icons.AutoMirrored.Filled.ArrowBack, contentDescription = "返回")
                    }
                },
            )
        },
        snackbarHost = { SnackbarHost(snackbarHostState) },
    ) { padding ->
        if (uiState.petsLoading) {
            // B1 加载态尾项（2026-11-02）：整页裸转圈 → 结构化骨架（ADR-239 口径），
            // 与全仓列表/详情页加载形态一致。
            SkeletonDetailPage(
                modifier = Modifier
                    .fillMaxSize()
                    .padding(padding),
            )
            return@Scaffold
        }

        Column(
            modifier = Modifier
                .fillMaxSize()
                .padding(padding)
                .verticalScroll(rememberScrollState())
                .padding(horizontal = Tokens.Spacing.Lg),
        ) {
            // ── 步骤徽标 ──
            Row(horizontalArrangement = Arrangement.spacedBy(Tokens.Spacing.Xs)) {
                DraftStepBadge("① 盲选精灵", uiState.step == DraftBattleViewModel.DraftStep.PICK)
                DraftStepBadge("② Ban 位", uiState.step == DraftBattleViewModel.DraftStep.BAN)
                DraftStepBadge("③ 反制配置", uiState.step == DraftBattleViewModel.DraftStep.CONFIG)
            }
            // 规则徽标（生成后展示服务端下发的命格；L1-018 客户端不硬编码）。
            uiState.draft?.let { draft ->
                Spacer(Modifier.height(Tokens.Spacing.Xs))
                Text(
                    text = "本局规则：3v3 · ${draft.modeRules.lives} 命格 · 对面阵容由实战热门小轴生成",
                    fontSize = Tokens.Text.CaptionSize,
                    color = LoyThemeColors.TextSecondary,
                )
            }
            Spacer(Modifier.height(Tokens.Spacing.Md))

            when (uiState.step) {
                DraftBattleViewModel.DraftStep.PICK -> PickStep(
                    picked = uiState.picked,
                    reuseAvailable = uiState.reuseMemory != null,
                    onReuse = { viewModel.reuseLastTeam() },
                    onSlotClick = { pickerTarget = "pick" },
                    onNext = { viewModel.confirmPicked() },
                )

                DraftBattleViewModel.DraftStep.BAN -> BanStep(
                    bans = uiState.bans,
                    generating = uiState.generating,
                    onSlotClick = { pickerTarget = "ban" },
                    onBack = { viewModel.backToPick() },
                    onGenerate = { viewModel.generate() },
                )

                DraftBattleViewModel.DraftStep.CONFIG -> ConfigStep(
                    uiState = uiState,
                    viewModel = viewModel,
                )
            }
            Spacer(Modifier.height(Tokens.Spacing.Lg))
        }
    }

    // 盲选 / ban 共用选宠弹窗（onPick 回调按目标分流；满额关面板由上方状态驱动）。
    if (pickerTarget != null) {
        val target = pickerTarget
        PetSelectSheet(
            pets = uiState.pets,
            onDismiss = { pickerTarget = null },
            onSelect = { formUid ->
                if (target == "ban") viewModel.banPet(formUid) else viewModel.pickPet(formUid)
            },
        )
    }
}

// ─────────────────────────────────────────────────────────────
// 步骤 ①：盲选 3 只
// ─────────────────────────────────────────────────────────────

/** 盲选步：3 个槽位卡（点击弹全图鉴选择）+ 沿用上次配队 + 下一步。 */
@Composable
private fun PickStep(
    picked: List<PetForm>,
    reuseAvailable: Boolean,
    onReuse: () -> Unit,
    onSlotClick: () -> Unit,
    onNext: () -> Unit,
) {
    Column(verticalArrangement = Arrangement.spacedBy(Tokens.Spacing.Sm)) {
        Text(
            text = "先盲选 3 只精灵（此时还看不到对面）——同一进化链只能带一只",
            fontSize = Tokens.Text.CaptionSize,
            color = LoyThemeColors.TextSecondary,
        )
        // 沿用上次配队（2026-10-26）：盲选 3 + ban + 共鸣魔法 + 配装一次代入
        if (reuseAvailable) {
            OutlinedButton(
                onClick = onReuse,
                shape = RoundedCornerShape(Tokens.Radius.Full),
                modifier = Modifier.fillMaxWidth(),
            ) {
                Text(
                    text = "沿用上次配队",
                    fontSize = Tokens.Text.CaptionSize,
                    fontWeight = FontWeight.SemiBold,
                    color = LoyThemeColors.Primary,
                )
            }
            Text(
                text = "盲选 3 / Ban / 共鸣魔法一次代入，生成后自动带入配装，仍可手动调整",
                fontSize = Tokens.Text.TinySize,
                color = LoyThemeColors.TextTertiary,
            )
        }
        Row(horizontalArrangement = Arrangement.spacedBy(Tokens.Spacing.Sm)) {
            repeat(DraftBattleViewModel.DRAFT_TEAM_SIZE) { i ->
                val pet = picked.getOrNull(i)
                DraftSlotCard(
                    pet = pet,
                    filledBorder = LoyThemeColors.Primary,
                    emptyText = "点击选择",
                    onClick = onSlotClick,
                    modifier = Modifier.weight(1f),
                )
            }
        }
        Button(
            onClick = onNext,
            enabled = picked.size >= DraftBattleViewModel.DRAFT_TEAM_SIZE,
            shape = RoundedCornerShape(Tokens.Radius.Full),
            colors = ButtonDefaults.buttonColors(
                containerColor = LoyThemeColors.Primary,
                contentColor = Color.White,
                disabledContainerColor = LoyThemeColors.Primary.copy(alpha = 0.35f),
                disabledContentColor = Color.White.copy(alpha = 0.8f),
            ),
            modifier = Modifier
                .fillMaxWidth()
                .height(48.dp),
        ) {
            Text("下一步：Ban 位", fontSize = Tokens.Text.TitleSmallSize, fontWeight = FontWeight.SemiBold)
        }
    }
}

// ─────────────────────────────────────────────────────────────
// 步骤 ②：ban 2 只
// ─────────────────────────────────────────────────────────────

/** ban 步：2 个 ban 槽位卡（错误色边框）+ 返回 / 生成。 */
@Composable
private fun BanStep(
    bans: List<PetForm>,
    generating: Boolean,
    onSlotClick: () -> Unit,
    onBack: () -> Unit,
    onGenerate: () -> Unit,
) {
    Column(verticalArrangement = Arrangement.spacedBy(Tokens.Spacing.Sm)) {
        Text(
            text = "Ban 掉 2 只不想在对面看到的精灵（生成前生效，家族级）",
            fontSize = Tokens.Text.CaptionSize,
            color = LoyThemeColors.TextSecondary,
        )
        Row(horizontalArrangement = Arrangement.spacedBy(Tokens.Spacing.Sm)) {
            repeat(DraftBattleViewModel.DRAFT_BAN_SIZE) { i ->
                val pet = bans.getOrNull(i)
                DraftSlotCard(
                    pet = pet,
                    filledBorder = LoyThemeColors.Error,
                    emptyText = "点击 Ban",
                    onClick = onSlotClick,
                    leading = { Icon(Icons.Default.Block, contentDescription = null, tint = LoyThemeColors.Error, modifier = Modifier.size(14.dp)) },
                    modifier = Modifier.weight(1f),
                )
            }
        }
        Row(horizontalArrangement = Arrangement.spacedBy(Tokens.Spacing.Sm)) {
            OutlinedButton(
                onClick = onBack,
                shape = RoundedCornerShape(Tokens.Radius.Full),
                modifier = Modifier.height(48.dp),
            ) {
                Text("上一步")
            }
            Button(
                onClick = onGenerate,
                enabled = bans.size >= DraftBattleViewModel.DRAFT_BAN_SIZE && !generating,
                shape = RoundedCornerShape(Tokens.Radius.Full),
                colors = ButtonDefaults.buttonColors(
                    containerColor = LoyThemeColors.Primary,
                    contentColor = Color.White,
                    disabledContainerColor = LoyThemeColors.Primary.copy(alpha = 0.35f),
                    disabledContentColor = Color.White.copy(alpha = 0.8f),
                ),
                modifier = Modifier
                    .weight(1f)
                    .height(48.dp),
            ) {
                if (generating) {
                    CircularProgressIndicator(
                        color = Color.White,
                        strokeWidth = 2.dp,
                        modifier = Modifier.size(18.dp),
                    )
                    Spacer(Modifier.width(Tokens.Spacing.Sm))
                }
                Text(
                    text = if (generating) "正在生成对面阵容…" else "生成对面阵容",
                    fontSize = Tokens.Text.TitleSmallSize,
                    fontWeight = FontWeight.SemiBold,
                )
            }
        }
    }
}

// ─────────────────────────────────────────────────────────────
// 步骤 ③：揭示 + 反制配置 + 首发 + 难度
// ─────────────────────────────────────────────────────────────

/** 配置步主体：揭示卡（只露身份）+ 3 张我方配置卡 + 首发 + 难度 + 开战。 */
@Composable
private fun ConfigStep(
    uiState: DraftBattleViewModel.UiState,
    viewModel: DraftBattleViewModel,
) {
    Column(verticalArrangement = Arrangement.spacedBy(Tokens.Spacing.Md)) {
        // ── 对面揭示（只显示头像/名字/属性，不显示配招——D3 口径） ──
        Card(
            shape = RoundedCornerShape(Tokens.Radius.Lg),
            colors = CardDefaults.cardColors(containerColor = LoyThemeColors.SurfaceSecondary),
            modifier = Modifier.fillMaxWidth(),
        ) {
            Column(modifier = Modifier.padding(Tokens.Spacing.Md)) {
                Text(
                    text = "对面阵容（已揭示）",
                    fontSize = Tokens.Text.TitleSmallSize,
                    fontWeight = FontWeight.SemiBold,
                    color = LoyThemeColors.TextPrimary,
                )
                Spacer(Modifier.height(Tokens.Spacing.Sm))
                Row(horizontalArrangement = Arrangement.spacedBy(Tokens.Spacing.Sm)) {
                    uiState.enemyForms.forEach { form ->
                        Row(
                            verticalAlignment = Alignment.CenterVertically,
                            modifier = Modifier
                                .background(
                                    LoyThemeColors.Surface,
                                    RoundedCornerShape(Tokens.Radius.Md),
                                )
                                .padding(horizontal = Tokens.Spacing.Sm, vertical = Tokens.Spacing.Xs),
                        ) {
                            PetSpriteImage(
                                pinyin = form.spritePinyin,
                                petName = form.petName,
                                type = form.primaryType,
                                size = 36.dp,
                            )
                            Spacer(Modifier.width(Tokens.Spacing.Xs))
                            Column {
                                Text(
                                    text = formDisplayName(form),
                                    fontSize = Tokens.Text.CaptionSize,
                                    fontWeight = FontWeight.Medium,
                                    color = LoyThemeColors.TextPrimary,
                                    maxLines = 1,
                                    overflow = TextOverflow.Ellipsis,
                                )
                                Row {
                                    TypeIcon(type = form.primaryType, zhName = Tokens.Type.zhNames[form.primaryType] ?: form.primaryType, size = 12.dp)
                                    form.secondaryType?.let {
                                        Spacer(Modifier.width(Tokens.Spacing.Micro))
                                        TypeIcon(type = it, zhName = Tokens.Type.zhNames[it.lowercase()] ?: it, size = 12.dp)
                                    }
                                }
                            }
                        }
                    }
                }
                Spacer(Modifier.height(Tokens.Spacing.Xs))
                Text(
                    text = "对面只揭示身份，配招配装在对战中才会揭晓",
                    fontSize = Tokens.Text.TinySize,
                    color = LoyThemeColors.TextTertiary,
                )
            }
        }

        // ── 我方 3 张反制配置卡 ──
        uiState.picked.forEachIndexed { index, pickedForm ->
            PetConfigCard(
                index = index,
                pickedForm = pickedForm,
                config = uiState.configs[index],
                viewModel = remember(viewModel) { viewModel.asDraftConfigController() },
            )
        }

        // ── 队伍共鸣魔法（队伍级配置；2026-10-15 用户反馈「没有配置共鸣魔法的地方」补入口，
        //    此前恒 null → 选秀局玩家带不上共鸣魔法。写 playerTeam.resonanceMagicItemId
        //    → BattleTeamSpecBuilder 快照 my.resonance_magic） ──
        Row(verticalAlignment = Alignment.CenterVertically) {
            Text("共鸣魔法", fontSize = Tokens.Text.CaptionSize, color = LoyThemeColors.TextSecondary)
            Spacer(Modifier.width(Tokens.Spacing.Sm))
            ResonanceMagicPill(
                selected = uiState.resonanceMagics.find { it.itemId == uiState.magicItemId },
                magics = uiState.resonanceMagics,
                onSelect = viewModel::setMagic,
            )
        }

        // ── 选首发（3 选 1） ──
        Row(verticalAlignment = Alignment.CenterVertically) {
            Text("首发", fontSize = Tokens.Text.CaptionSize, color = LoyThemeColors.TextSecondary)
            Spacer(Modifier.width(Tokens.Spacing.Sm))
            uiState.picked.forEachIndexed { i, picked ->
                val form = viewModel.formOfUid(uiState.configs[i].formUid) ?: picked
                val active = uiState.starterIndex == i
                Box(
                    modifier = Modifier
                        .padding(end = Tokens.Spacing.Sm)
                        .size(52.dp)
                        .border(
                            width = if (active) 2.dp else 1.dp,
                            color = if (active) LoyThemeColors.Primary else LoyThemeColors.Divider,
                            shape = RoundedCornerShape(Tokens.Radius.Md),
                        )
                        .clickable { viewModel.setStarter(i) },
                    contentAlignment = Alignment.Center,
                ) {
                    PetSpriteImage(
                        pinyin = form.spritePinyin,
                        petName = form.petName,
                        type = form.primaryType,
                        size = 44.dp,
                    )
                }
            }
        }

        // ── 难度三档（Free/Standard/Elite，默认设备档；开局前一次性选定，ADR-054） ──
        Row(verticalAlignment = Alignment.CenterVertically) {
            Text("AI 难度", fontSize = Tokens.Text.CaptionSize, color = LoyThemeColors.TextSecondary)
            Spacer(Modifier.width(Tokens.Spacing.Sm))
            listOf("Free" to "入门", "Standard" to "标准", "Elite" to "精英").forEach { (grade, label) ->
                FilterChip(
                    selected = uiState.grade == grade,
                    onClick = { viewModel.setGrade(grade) },
                    label = { Text(label, fontSize = Tokens.Text.CaptionSize) },
                    shape = RoundedCornerShape(Tokens.Radius.Pill),
                    colors = FilterChipDefaults.filterChipColors(
                        selectedContainerColor = LoyThemeColors.Primary.copy(alpha = 0.15f),
                        selectedLabelColor = LoyThemeColors.Primary,
                    ),
                    modifier = Modifier.padding(end = Tokens.Spacing.Xs),
                )
            }
        }

        // ── 开战 ──
        Button(
            onClick = { viewModel.startBattle() },
            enabled = !uiState.starting,
            shape = RoundedCornerShape(Tokens.Radius.Full),
            colors = ButtonDefaults.buttonColors(
                containerColor = LoyThemeColors.Primary,
                contentColor = Color.White,
            ),
            modifier = Modifier
                .fillMaxWidth()
                .height(52.dp),
        ) {
            Text("开始对战", fontSize = Tokens.Text.TitleMediumSize, fontWeight = FontWeight.SemiBold)
        }
    }
}

/**
 * 单只反制配置卡（形态切换 + 常见配装一键填入 + 性格 + 个体值快捷 + 血脉 + 4 技能槽）。
 * 技能池按当前形态惰性加载（LaunchedEffect(formUid)，形态切换自动重查）。
 */
@Composable
internal fun PetConfigCard(
    index: Int,
    pickedForm: PetForm,
    config: DraftBattleViewModel.DraftPetConfig,
    viewModel: DraftConfigController,
) {
    val form = viewModel.formOfUid(config.formUid) ?: pickedForm
    val formOptions = viewModel.normalFormsOf(pickedForm)
    var skillPool by remember(config.formUid) { mutableStateOf<List<Skill>>(emptyList()) }
    var skillSheetOpen by remember { mutableStateOf(false) }
    var natureMenuOpen by remember { mutableStateOf(false) }
    var bloodMenuOpen by remember { mutableStateOf(false) }
    var formMenuOpen by remember { mutableStateOf(false) }

    LaunchedEffect(config.formUid) {
        skillPool = viewModel.skillPoolFor(config.formUid)
    }

    Card(
        shape = RoundedCornerShape(Tokens.Radius.Lg),
        colors = CardDefaults.cardColors(containerColor = LoyThemeColors.Surface),
        modifier = Modifier.fillMaxWidth(),
    ) {
        Column(
            verticalArrangement = Arrangement.spacedBy(Tokens.Spacing.Sm),
            modifier = Modifier.padding(Tokens.Spacing.Md),
        ) {
            // ── 头部：立绘 + 名字 + 属性 + 形态切换 + 常见配装 ──
            Row(verticalAlignment = Alignment.CenterVertically) {
                PetSpriteImage(
                    pinyin = form.spritePinyin,
                    petName = form.petName,
                    type = form.primaryType,
                    size = 44.dp,
                )
                Spacer(Modifier.width(Tokens.Spacing.Sm))
                Column(modifier = Modifier.weight(1f)) {
                    Text(
                        text = formDisplayName(form),
                        fontSize = Tokens.Text.TitleSmallSize,
                        fontWeight = FontWeight.SemiBold,
                        color = LoyThemeColors.TextPrimary,
                        maxLines = 1,
                        overflow = TextOverflow.Ellipsis,
                    )
                    Row {
                        TypeIcon(type = form.primaryType, zhName = Tokens.Type.zhNames[form.primaryType] ?: form.primaryType, size = 14.dp)
                        form.secondaryType?.let {
                            Spacer(Modifier.width(Tokens.Spacing.Micro))
                            TypeIcon(type = it, zhName = Tokens.Type.zhNames[it.lowercase()] ?: it, size = 14.dp)
                        }
                    }
                }
                // 形态切换（家族锁定，仅非首领形态；切换清空已选技能）。
                if (formOptions.size > 1) {
                    Box {
                        TextButton(
                            onClick = { formMenuOpen = true },
                            contentPadding = PaddingValues(horizontal = Tokens.Spacing.Xs),
                        ) {
                            Text(
                                text = form.formName.ifBlank { "形态" },
                                fontSize = Tokens.Text.CaptionSize,
                                color = LoyThemeColors.Primary,
                                maxLines = 1,
                            )
                        }
                        DropdownMenu(expanded = formMenuOpen, onDismissRequest = { formMenuOpen = false }) {
                            formOptions.forEach { option ->
                                DropdownMenuItem(
                                    text = { Text(option.formName.ifBlank { option.petName }, fontSize = Tokens.Text.CaptionSize) },
                                    onClick = {
                                        formMenuOpen = false
                                        if (option.id != config.formUid) {
                                            viewModel.changeForm(index, option.id)
                                        }
                                    },
                                )
                            }
                        }
                    }
                }
                TextButton(
                    onClick = { viewModel.applyCommonBuild(index) },
                    contentPadding = PaddingValues(horizontal = Tokens.Spacing.Xs),
                ) {
                    Text(
                        text = "按常见配装填入",
                        fontSize = Tokens.Text.CaptionSize,
                        color = LoyThemeColors.Primary,
                        maxLines = 1,
                    )
                }
            }

            // ── 性格（无性格（中性） + 30 标准性格，natureOptions 单源） ──
            ConfigRowLabel(label = "性格") {
                Box {
                    Text(
                        text = config.nature ?: "无性格（中性）",
                        fontSize = Tokens.Text.CaptionSize,
                        color = if (config.nature == null) LoyThemeColors.TextTertiary else LoyThemeColors.TextPrimary,
                        maxLines = 1,
                        overflow = TextOverflow.Ellipsis,
                        modifier = Modifier
                            .background(
                                LoyThemeColors.SurfaceSecondary,
                                RoundedCornerShape(Tokens.Radius.Sm),
                            )
                            .clickable { natureMenuOpen = true }
                            .padding(horizontal = Tokens.Spacing.Sm, vertical = Tokens.Spacing.Xs),
                    )
                    DropdownMenu(expanded = natureMenuOpen, onDismissRequest = { natureMenuOpen = false }) {
                        DropdownMenuItem(
                            text = { Text("无性格（中性）", fontSize = Tokens.Text.CaptionSize) },
                            onClick = {
                                natureMenuOpen = false
                                viewModel.updateConfig(index) { it.copy(nature = null) }
                            },
                        )
                        natureOptions.forEach { option ->
                            DropdownMenuItem(
                                text = { Text(option.name, fontSize = Tokens.Text.CaptionSize) },
                                onClick = {
                                    natureMenuOpen = false
                                    viewModel.updateConfig(index) { it.copy(nature = option.name) }
                                },
                            )
                        }
                    }
                }
            }

            // ── 个体值快捷（未选 = 满个体；选中项 60 最多 3 项） ──
            Row(
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.spacedBy(Tokens.Spacing.Xs),
            ) {
                ConfigTextLabel("个体值")
                listOf(
                    "hp" to "生命", "attack" to "物攻", "magicAttack" to "魔攻",
                    "defense" to "物防", "magicDefense" to "魔防", "speed" to "速度",
                ).forEach { (key, label) ->
                    FilterChip(
                        selected = key in config.ivKeys,
                        onClick = { viewModel.toggleIv(index, key) },
                        label = { Text(label, fontSize = Tokens.Text.TinySize) },
                        shape = RoundedCornerShape(Tokens.Radius.Pill),
                        colors = FilterChipDefaults.filterChipColors(
                            selectedContainerColor = LoyThemeColors.Primary.copy(alpha = 0.15f),
                            selectedLabelColor = LoyThemeColors.Primary,
                        ),
                    )
                }
            }
            Text(
                text = if (config.ivKeys.isEmpty()) "均衡（满个体）" else "自选天分（选中项 60）",
                fontSize = Tokens.Text.TinySize,
                color = LoyThemeColors.TextTertiary,
            )

            // ── 血脉（无 / 18 系别；常规模糊形态无首领选项——首领形态不可携带） ──
            ConfigRowLabel(label = "血脉") {
                Box {
                    Text(
                        text = config.bloodline ?: "无血脉",
                        fontSize = Tokens.Text.CaptionSize,
                        color = if (config.bloodline == null) LoyThemeColors.TextTertiary else LoyThemeColors.TextPrimary,
                        modifier = Modifier
                            .background(
                                LoyThemeColors.SurfaceSecondary,
                                RoundedCornerShape(Tokens.Radius.Sm),
                            )
                            .clickable { bloodMenuOpen = true }
                            .padding(horizontal = Tokens.Spacing.Sm, vertical = Tokens.Spacing.Xs),
                    )
                    DropdownMenu(expanded = bloodMenuOpen, onDismissRequest = { bloodMenuOpen = false }) {
                        DropdownMenuItem(
                            text = { Text("无血脉", fontSize = Tokens.Text.CaptionSize) },
                            onClick = {
                                bloodMenuOpen = false
                                viewModel.updateConfig(index) { it.copy(bloodline = null) }
                            },
                        )
                        // 排除 normal：游戏血脉体系 bloodId 0/1 = 无血脉，普通系无对应血脉
                        // （与 SkillConfigSheet / PetBuildEditScreen 同口径，ADR-317）。
                        Tokens.Type.allNames.filter { it != "normal" }.forEach { type ->
                            val zh = Tokens.Type.zhNames[type] ?: type
                            DropdownMenuItem(
                                text = { Text("${zh}系血脉", fontSize = Tokens.Text.CaptionSize) },
                                leadingIcon = {
                                    TypeIcon(type = type, zhName = zh, size = 16.dp)
                                },
                                onClick = {
                                    bloodMenuOpen = false
                                    viewModel.updateConfig(index) { it.copy(bloodline = "${zh}系血脉") }
                                },
                            )
                        }
                    }
                }
            }

            // ── 咕噜球（仅"契约的形状"特性持有者；BallSelector 自带标题/说明。
            //    ADR-113 §2.1「咕噜球全开放」承诺项，2026-10-15 用户反馈后补齐） ──
            if (form.hasBallTypeTrait) {
                BallSelector(
                    value = config.ballType?.let { name -> BallType.entries.firstOrNull { it.name == name } },
                    onSelect = { viewModel.updateBallType(index, it) },
                )
            }

            // ── 4 技能槽（形态可学面；点击弹技能选择面板） ──
            Row(
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.spacedBy(Tokens.Spacing.Xs),
            ) {
                ConfigTextLabel("技能")
                repeat(DraftBattleViewModel.DRAFT_SKILL_MAX) { slot ->
                    val skillId = config.skills.getOrNull(slot)
                    val skill = skillPool.firstOrNull { it.id == skillId }
                    Text(
                        text = skill?.name ?: "空",
                        fontSize = Tokens.Text.CaptionSize,
                        color = if (skill == null) LoyThemeColors.TextTertiary else LoyThemeColors.TextPrimary,
                        maxLines = 1,
                        overflow = TextOverflow.Ellipsis,
                        modifier = Modifier
                            .border(
                                width = 1.dp,
                                color = if (skill == null) LoyThemeColors.Divider else LoyThemeColors.DividerStrong,
                                shape = RoundedCornerShape(Tokens.Radius.Sm),
                            )
                            .clickable { skillSheetOpen = true }
                            .padding(horizontal = Tokens.Spacing.Sm, vertical = Tokens.Spacing.Xs),
                    )
                }
            }
        }
    }

    // 技能选择面板（形态可学技能池，勾选上限 4）。
    if (skillSheetOpen) {
        SkillPickSheet(
            pool = skillPool,
            selectedIds = config.skills,
            onToggle = { viewModel.toggleSkill(index, it) },
            onDismiss = { skillSheetOpen = false },
        )
    }
}

// ─────────────────────────────────────────────────────────────
// 共用小组件
// ─────────────────────────────────────────────────────────────

/** 步骤徽标（当前步主色描边高亮）。 */
@Composable
private fun DraftStepBadge(label: String, active: Boolean) {
    Box(
        modifier = Modifier
            .border(
                width = 1.dp,
                color = if (active) LoyThemeColors.Primary else LoyThemeColors.Divider,
                shape = RoundedCornerShape(Tokens.Radius.Pill),
            )
            .padding(horizontal = Tokens.Spacing.Sm, vertical = Tokens.Spacing.Micro),
    ) {
        Text(
            text = label,
            fontSize = Tokens.Text.TinySize,
            fontWeight = if (active) FontWeight.SemiBold else FontWeight.Normal,
            color = if (active) LoyThemeColors.Primary else LoyThemeColors.TextTertiary,
        )
    }
}

/** 盲选 / ban 槽位卡（空态虚线占位；填充态立绘 + 名字）。 */
@Composable
private fun DraftSlotCard(
    pet: PetForm?,
    filledBorder: Color,
    emptyText: String,
    onClick: () -> Unit,
    modifier: Modifier = Modifier,
    leading: (@Composable () -> Unit)? = null,
) {
    Column(
        horizontalAlignment = Alignment.CenterHorizontally,
        verticalArrangement = Arrangement.Center,
        modifier = modifier
            .height(112.dp)
            .border(
                width = 1.dp,
                color = if (pet != null) filledBorder else LoyThemeColors.Divider,
                shape = RoundedCornerShape(Tokens.Radius.Lg),
            )
            .clickable(onClick = onClick)
            .padding(Tokens.Spacing.Xs),
    ) {
        if (pet != null) {
            PetSpriteImage(
                pinyin = pet.spritePinyin,
                petName = pet.petName,
                type = pet.primaryType,
                size = 48.dp,
            )
            Spacer(Modifier.height(Tokens.Spacing.Micro))
            Text(
                text = formDisplayName(pet),
                fontSize = Tokens.Text.TinySize,
                color = LoyThemeColors.TextPrimary,
                maxLines = 1,
                overflow = TextOverflow.Ellipsis,
            )
        } else {
            leading?.invoke()
            Text(emptyText, fontSize = Tokens.Text.TinySize, color = LoyThemeColors.TextTertiary)
        }
    }
}

/** 配置行（左侧固定标签 + 右侧内容）。 */
@Composable
private fun ConfigRowLabel(label: String, content: @Composable () -> Unit) {
    Row(verticalAlignment = Alignment.CenterVertically) {
        ConfigTextLabel(label)
        content()
    }
}

/** 配置标签文案（固定宽度对齐）。 */
@Composable
private fun ConfigTextLabel(label: String) {
    Text(
        text = label,
        fontSize = Tokens.Text.CaptionSize,
        color = LoyThemeColors.TextSecondary,
        modifier = Modifier.width(48.dp),
    )
}

/** 形态展示名（有形态名时「精灵名·形态名」）。 */
private fun formDisplayName(form: PetForm): String =
    if (form.formName.isNotBlank()) "${form.petName}·${form.formName}" else form.petName

/** 技能选择面板（ModalBottomSheet：可学池列表 + 威力/属性，勾选上限由 VM 拦截）。 */
@OptIn(ExperimentalMaterial3Api::class)
@Composable
internal fun SkillPickSheet(
    pool: List<Skill>,
    selectedIds: List<Int>,
    onToggle: (Int) -> Unit,
    onDismiss: () -> Unit,
) {
    ModalBottomSheet(onDismissRequest = onDismiss) {
        Column(
            modifier = Modifier
                .fillMaxWidth()
                .padding(horizontal = Tokens.Spacing.Md),
        ) {
            Text(
                text = "选择技能（最多 ${DraftBattleViewModel.DRAFT_SKILL_MAX} 个）",
                fontWeight = FontWeight.Bold,
                fontSize = Tokens.Text.TitleMediumSize,
                modifier = Modifier.padding(bottom = Tokens.Spacing.Sm),
            )
            LazyColumn(
                contentPadding = PaddingValues(bottom = Tokens.Spacing.Xl),
                modifier = Modifier.height(420.dp),
            ) {
                items(pool, key = { it.id }) { skill ->
                    val selected = skill.id in selectedIds
                    Row(
                        verticalAlignment = Alignment.CenterVertically,
                        modifier = Modifier
                            .fillMaxWidth()
                            .clickable { onToggle(skill.id) }
                            .padding(vertical = Tokens.Spacing.Sm, horizontal = Tokens.Spacing.Xs),
                    ) {
                        TypeIcon(
                            type = skill.type,
                            zhName = Tokens.Type.zhNames[skill.type.lowercase()] ?: skill.type,
                            size = 18.dp,
                        )
                        Spacer(Modifier.width(Tokens.Spacing.Sm))
                        Column(modifier = Modifier.weight(1f)) {
                            Text(
                                text = skill.name,
                                fontSize = Tokens.Text.BodySecondarySize,
                                color = if (selected) LoyThemeColors.Primary else LoyThemeColors.TextPrimary,
                            )
                            Text(
                                text = "威力 ${skill.power} · ${skillCategoryLabel(skill.category)}",
                                fontSize = Tokens.Text.TinySize,
                                color = LoyThemeColors.TextTertiary,
                            )
                        }
                        if (selected) {
                            Text(
                                text = "已选",
                                fontSize = Tokens.Text.TinySize,
                                color = LoyThemeColors.Primary,
                            )
                        }
                    }
                }
            }
        }
    }
}

/** 技能分类中文（physical=物理 / magical=魔法 / status=变化）。 */
private fun skillCategoryLabel(category: String): String = when (category) {
    "physical" -> "物理"
    "magical" -> "魔法"
    else -> "变化"
}
