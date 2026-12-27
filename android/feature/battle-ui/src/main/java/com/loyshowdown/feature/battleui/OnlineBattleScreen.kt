@file:OptIn(androidx.compose.material3.ExperimentalMaterial3Api::class)

package com.loyshowdown.feature.battleui

import androidx.compose.foundation.ScrollState
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.lazy.LazyRow
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.CircleShape
import coil.compose.AsyncImage
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.filled.ArrowBack
import androidx.compose.material.icons.filled.AutoAwesome
import androidx.compose.material.icons.filled.Block
import androidx.compose.material.icons.filled.Bolt
import androidx.compose.material.icons.filled.CheckCircle
import androidx.compose.material.icons.filled.ChevronRight
import androidx.compose.material.icons.filled.Close
import androidx.compose.material.icons.filled.Favorite
import androidx.compose.material.icons.filled.FavoriteBorder
import androidx.compose.material.icons.filled.Groups
import androidx.compose.material.icons.filled.Person
import androidx.compose.material.icons.filled.Star
import androidx.compose.material.icons.filled.StarBorder
import androidx.compose.material.icons.outlined.Info
import androidx.compose.material.icons.outlined.Warning
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.semantics.testTag
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import android.widget.Toast
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import androidx.hilt.navigation.compose.hiltViewModel
import androidx.navigation.NavController
import com.loyshowdown.core.data.model.online.LegalSkillChoice
import com.loyshowdown.core.data.model.online.PetPreview
import com.loyshowdown.core.ui.components.BackToTopFab
import com.loyshowdown.core.ui.components.HarmonyTopBar
import com.loyshowdown.core.ui.components.TermRichText
import com.loyshowdown.core.ui.components.TypeIcon
import com.loyshowdown.core.ui.components.battle.BattleEventLog
import com.loyshowdown.core.ui.components.battle.BattlePetInfoCard
import com.loyshowdown.feature.battleui.motion.BattleMotionPlayer
import com.loyshowdown.feature.battleui.motion.rememberBattleMotionController
import com.loyshowdown.core.ui.components.battle.BattleSkillButton
import com.loyshowdown.core.ui.components.battle.BattleStatusBar
import com.loyshowdown.core.ui.components.battle.HpTextMode
import com.loyshowdown.core.ui.theme.LoyThemeColors
import com.loyshowdown.core.ui.theme.Tokens
import androidx.compose.ui.res.stringResource
import kotlinx.coroutines.delay
import androidx.activity.compose.BackHandler

private val ResultLabelSize = 28.sp // 展示字形：对战结果大字

/**
 * 在线对战宿主页 —— 单页承载匹配 → 首发确认 → 对战 → 结算全流程。
 *
 * 对齐 Flutter BattleFeature（内部 Navigator 切换 MatchmakingPage/ReadyPage/BattlePage），
 * 用 VM 阶段切换替代子路由（保证会话状态不丢失）。
 *
 * 三种入口（经路由参数区分）：
 * - `teamId` 且无 roomId → 66 单打在线匹配（入队 → 长轮询 → 配对）；
 * - `roomId + playerId` → 自建房间 / 神秘人挑战接受（直接 WS 绑定首发确认）。
 *
 * 对战 UI 复用 `ui/components/battle`（BattleStatusBar / BattlePetInfoCard /
 * BattleEventLog / BattleSkillButton），服务端全量状态渲染（瘦客户端）。
 *
 * ✅ 符合 L1-003（UI 仅渲染）、L1-006（惰性构建）、L2-005（const 优先）
 */
@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun OnlineBattleScreen(
    navController: NavController,
    teamId: String?,
    roomId: String?,
    playerId: String?,
    matchType: String,
    enemyName: String?,
    viewModel: OnlineBattleViewModel = hiltViewModel(),
) {
    val uiState by viewModel.uiState.collectAsStateWithLifecycle()
    val readyScrollState = rememberScrollState()
    val endedScrollState = rememberScrollState()

    // 初始化：挂回退/结束回调 + 启动会话（仅一次）。
    LaunchedEffect(Unit) {
        viewModel.onAiFallback = {
            // 匹配超时回退本地 AI：转 AI 匹配页（其内部生成 AI 队伍后进本地对战）。
            // P1-21：aiSource=fallback 透传（玩家以为在打真人，行为真实 → turns 正常上传，
            // 对齐参考端 battle_entry.dart onAiFallback → AiBattleMatchmakingPage(aiSource)）。
            val t = teamId ?: ""
            navController.navigate("ai_battle_matchmaking?teamId=$t&aiSource=fallback") {
                popUpTo("online_battle") { inclusive = true }
            }
        }
        viewModel.startOnline(teamId, roomId, playerId, matchType, enemyName)
    }

    // AD-3：匹配中返回键等价于取消（走服务端离开队列 + 退出页；顶栏已隐藏）。
    if (uiState.phase == OnlineBattleViewModel.Phase.MATCHMAKING) {
        BackHandler {
            viewModel.cancelMatchmaking()
            navController.popBackStack()
        }
    }

    val title = when (uiState.phase) {
        OnlineBattleViewModel.Phase.MATCHMAKING -> stringResource(R.string.online_battle_title_matchmaking)
        OnlineBattleViewModel.Phase.READY -> stringResource(R.string.online_battle_title_ready)
        OnlineBattleViewModel.Phase.ENDED -> stringResource(R.string.online_battle_title_ended)
        OnlineBattleViewModel.Phase.ERROR -> stringResource(R.string.online_battle_title_error)
        else -> stringResource(R.string.online_battle_title_default)
    }

    Scaffold(
        modifier = Modifier.semantics { testTag = "scaffold_online_battle" },
        topBar = {
            // AD-3：匹配中页无页级标题（B2-Android 收敛），其余阶段保留顶栏。
            if (uiState.phase != OnlineBattleViewModel.Phase.MATCHMAKING &&
                uiState.phase != OnlineBattleViewModel.Phase.READY) {
            HarmonyTopBar(
                title = { Text(title) },
                navigationIcon = {
                    IconButton(onClick = {
                        when (uiState.phase) {
                            // 匹配中取消：走服务端离开队列。
                            OnlineBattleViewModel.Phase.MATCHMAKING -> viewModel.cancelMatchmaking()
                            // 对局中返回：投降（避免静默挂机判负）。
                            OnlineBattleViewModel.Phase.BATTLING -> viewModel.forfeit()
                            // 其余阶段直接退出（会话已结束/出错）。
                            else -> viewModel.reset()
                        }
                        navController.popBackStack()
                    }) {
                        Icon(Icons.AutoMirrored.Filled.ArrowBack, contentDescription = stringResource(R.string.online_battle_content_desc_back))
                    }
                },
                colors = TopAppBarDefaults.topAppBarColors(
                    containerColor = MaterialTheme.colorScheme.surface,
                ),
            )
            }
        },
        // 回到顶部（滚动超过一屏显示，公共组件 BackToTopFab）
        floatingActionButton = {
            when (uiState.phase) {
                OnlineBattleViewModel.Phase.ENDED -> BackToTopFab(scrollState = endedScrollState)
                else -> Unit
            }
        },
    ) { padding ->
        Box(
            modifier = Modifier
                .fillMaxSize()
                .padding(padding),
        ) {
            when (uiState.phase) {
                OnlineBattleViewModel.Phase.IDLE ->
                    CenterLoading(stringResource(R.string.online_battle_loading_entering))
                OnlineBattleViewModel.Phase.MATCHMAKING ->
                    BattleMatchmaking(
                        mode = BattleMatchmakingMode.Online,
                        playerName = uiState.myPlayerName,
                        onCancel = {
                            viewModel.cancelMatchmaking()
                            navController.popBackStack()
                        },
                    )
                OnlineBattleViewModel.Phase.READY ->
                    ReadyContent(
                        uiState = uiState,
                        onConfirm = { petId -> viewModel.confirmStarter(petId) },
                        onExit = {
                            viewModel.reset()
                            navController.popBackStack()
                        },
                    )
                OnlineBattleViewModel.Phase.BATTLING ->
                    BattleContent(
                        uiState = uiState,
                        viewModel = viewModel,
                    )
                OnlineBattleViewModel.Phase.RECONNECTING ->
                    BattleContent(
                        uiState = uiState,
                        viewModel = viewModel,
                        reconnecting = true,
                    )
                OnlineBattleViewModel.Phase.ENDED ->
                    EndedContent(
                        uiState = uiState,
                        viewModel = viewModel,
                        navController = navController,
                        scrollState = endedScrollState,
                        onExit = {
                            viewModel.reset()
                            navController.popBackStack()
                        },
                    )
                OnlineBattleViewModel.Phase.ERROR ->
                    ErrorContent(
                        message = uiState.errorMessage ?: stringResource(R.string.online_battle_error_default),
                        onExit = {
                            viewModel.dismissError()
                            navController.popBackStack()
                        },
                    )
                OnlineBattleViewModel.Phase.AI_FALLBACK ->
                    CenterLoading(stringResource(R.string.online_battle_loading_ai_fallback))
            }
        }
    }
}

// ════════════════════════════════════════════════════════════════════
// 首发确认（对齐 Flutter ReadyPage：首发网格 + 确认按钮 + 30s 倒计时）
// ════════════════════════════════════════════════════════════════════

@Composable
private fun ReadyContent(
    uiState: OnlineBattleViewModel.UiState,
    onConfirm: (String?) -> Unit,
    onExit: () -> Unit,
) {
    val pets = uiState.readyPets
    var starterIndex by remember { mutableStateOf(0) }
    // OP1-2：中央详情卡展开（槽位 ⓘ 切换；null=空态提示）。
    var detailIndex by remember { mutableStateOf<Int?>(null) }
    var countdown by remember { mutableStateOf(30) }
    // OP1-4：rememberUpdatedState 保证 LaunchedEffect(Unit) 闭包读到最新确认态/回调。
    val latestMyConfirmed by rememberUpdatedState(uiState.myConfirmed)
    val latestEnemyConfirmed by rememberUpdatedState(uiState.enemyConfirmed)
    val latestOnExit by rememberUpdatedState(onExit)
    LaunchedEffect(Unit) {
        while (countdown > 0) {
            delay(1000)
            countdown--
        }
        // OP1-4：倒计时归零且未双方确认 → 客户端主动退出；已双方确认交由 EvtBattleStart 切 BATTLING。
        if (!latestMyConfirmed || !latestEnemyConfirmed) {
            latestOnExit()
        }
    }
    // 选中越界收敛（对齐 Web BattleReadyStage useEffect）。
    LaunchedEffect(pets.size, starterIndex) {
        if (starterIndex >= pets.size && pets.isNotEmpty()) starterIndex = 0
    }

    if (pets.isEmpty()) {
        CenterLoading(stringResource(R.string.online_battle_loading_lineup))
        return
    }

    // B3-Android（ADR-053 AD-4）：整页形态收敛为共用 BattleReadyStage（横竖屏/双方6槽/中央详情/底栏）。
    BattleReadyStage(
        myPets = pets.map {
            ReadySlotPet(key = it.petFormId ?: it.name, name = it.name, types = it.types, formName = it.formName)
        },
        enemyPets = uiState.enemyTeam.map {
            // 形态级展示（CORR-RECOG-003）：PetPreview.formName 在防作弊契约白名单内，
            // 多形态同名（4×卡瓦重）按槽可区分；旧服务端缺席 → null 走名字级（零破坏）。
            ReadySlotPet(key = it.name, name = it.name, types = listOfNotNull(it.type1, it.type2), formName = it.formName)
        },
        selectedIndex = starterIndex,
        onSelectIndex = { starterIndex = it },
        myConfirmed = uiState.myConfirmed,
        enemyConfirmed = uiState.enemyConfirmed,
        myPlayerName = uiState.myPlayerName,
        enemyPlayerName = uiState.enemyName?.takeIf { it.isNotBlank() }
            ?: stringResource(R.string.online_battle_ready_waiting_opponent_join),
        onExit = onExit,
        onConfirm = { pets.getOrNull(starterIndex)?.let { onConfirm(it.petFormId) } },
        countdownSeconds = countdown,
        roomId = uiState.roomId,
        statusText = when {
            uiState.myConfirmed && uiState.enemyConfirmed -> stringResource(R.string.online_battle_ready_both_confirmed)
            uiState.enemyConfirmed -> stringResource(R.string.online_battle_ready_enemy_confirmed)
            uiState.myConfirmed -> stringResource(R.string.online_battle_ready_my_confirmed)
            else -> stringResource(R.string.online_battle_ready_waiting, countdown)
        },
        onShowDetail = { detailIndex = if (detailIndex == it) null else it },
        detailContent = detailIndex?.let { idx ->
            pets.getOrNull(idx)?.let { pet ->
                { ReadyPetDetailCard(pet = pet) }
            }
        },
    )
}

/** 玩家名框（对齐 ReadyPage._PlayerNameBox：阵营色底 + 名 + 确认绿勾；AI 场景加标识）。 */

// ════════════════════════════════════════════════════════════════════
// OP1-2：精灵详情卡（对齐 ReadyPage 中央详情卡）
//   PetProfile（属性/血脉）→ 六维（性格箭头/尾标）→ 弱点抵抗 → 特性 → 携带技能
// ════════════════════════════════════════════════════════════════════

@Composable
private fun ReadyPetDetailCard(pet: OnlineBattleViewModel.ReadyPetUi) {
    val nature = pet.nature.orEmpty()
    val (increasedStat, decreasedStat) = parseNatureModifier(nature)

    Surface(
        shape = RoundedCornerShape(Tokens.Radius.Lg),
        color = MaterialTheme.colorScheme.surface,
        border = androidx.compose.foundation.BorderStroke(
            1.dp,
            LoyThemeColors.Primary.copy(alpha = 0.25f),
        ),
        modifier = Modifier.fillMaxWidth(),
    ) {
        Column(modifier = Modifier.padding(Tokens.Spacing.Md)) {
            // 头部：属性 + 名称 + 血脉徽章（对齐 PetProfileSection：name 16 bold + 满血条语义；
            // 首发阶段满血，血条信息由 HpBar 占位省略 —— 血量非首发决策字段）。
            Row(verticalAlignment = Alignment.CenterVertically) {
                Row(horizontalArrangement = Arrangement.spacedBy(Tokens.Spacing.Xs)) {
                    pet.types.forEach { t ->
                        TypeIcon(
                            type = t,
                            zhName = Tokens.Type.zhNames[t] ?: t,
                            size = 20.dp,
                        )
                    }
                }
                Spacer(Modifier.width(Tokens.Spacing.Md))
                Text(
                    text = pet.name,
                    fontSize = Tokens.Text.TitleMediumSize,
                    fontWeight = FontWeight.Bold,
                    color = LoyThemeColors.TextPrimary,
                    modifier = Modifier.weight(1f),
                )
                pet.bloodline?.let { bl ->
                    Surface(
                        shape = RoundedCornerShape(Tokens.Radius.Pill),
                        color = LoyThemeColors.Primary.copy(alpha = 0.1f),
                    ) {
                        Text(
                            text = bl,
                            fontSize = Tokens.Text.TinySize,
                            color = LoyThemeColors.Primary,
                            modifier = Modifier.padding(horizontal = Tokens.Spacing.Sm, vertical = Tokens.Spacing.Chip),
                        )
                    }
                }
            }

            Spacer(Modifier.height(Tokens.Spacing.Md))

            // 六维属性（对齐 rd:1017-1051：六行固定顺序 + 性格箭头/行尾标签；值 = 种族值原样直显）。
            Text(
                text = stringResource(R.string.online_battle_ready_six_stats),
                fontSize = Tokens.Text.LabelMediumSize,
                fontWeight = FontWeight.Bold,
                color = LoyThemeColors.TextSecondary,
            )
            Spacer(Modifier.height(Tokens.Spacing.Xs))
            val rows = listOf(
                Triple("HP", pet.hp, "hp"),
                Triple("物攻", pet.attack, "attack"),
                Triple("魔攻", pet.magicAttack, "magicAttack"),
                Triple("物防", pet.defense, "defense"),
                Triple("魔防", pet.magicDefense, "magicDefense"),
                Triple("速度", pet.speed, "speed"),
            )
            rows.forEach { (label, value, key) ->
                val inc = increasedStat == key
                val dec = decreasedStat == key
                Row(verticalAlignment = Alignment.CenterVertically) {
                    if (inc) {
                        Text("▲", color = Color(0xFF2E7D32), fontSize = Tokens.Text.TinySize)
                    } else if (dec) {
                        Text("▼", color = Color(0xFFC62828), fontSize = Tokens.Text.TinySize)
                    } else {
                        Spacer(Modifier.width(Tokens.Spacing.Md))
                    }
                    Spacer(Modifier.width(Tokens.Spacing.Xs))
                    Text(
                        text = label,
                        fontSize = Tokens.Text.CaptionSize,
                        color = LoyThemeColors.TextSecondary,
                        modifier = Modifier.width(36.dp),
                    )
                    Text(
                        text = "$value",
                        fontSize = Tokens.Text.BodySecondarySize,
                        fontWeight = FontWeight.Bold,
                        color = when {
                            inc -> Color(0xFF2E7D32)
                            dec -> Color(0xFFC62828)
                            else -> LoyThemeColors.TextPrimary
                        },
                        modifier = Modifier.weight(1f),
                    )
                    if (inc) {
                        Text(
                            text = stringResource(R.string.online_battle_ready_nature_plus),
                            fontSize = Tokens.Text.TinySize,
                            color = Color(0xFF2E7D32),
                        )
                    } else if (dec) {
                        Text(
                            text = stringResource(R.string.online_battle_ready_nature_minus),
                            fontSize = Tokens.Text.TinySize,
                            color = Color(0xFFC62828),
                        )
                    }
                }
            }

            Spacer(Modifier.height(Tokens.Spacing.Md))

            // 弱点抵抗（对齐 WeaknessSection：弱点绿倍率 / 抵抗红倍率；空态「无克制关系」）。
            Text(
                text = stringResource(R.string.online_battle_ready_weakness_resist),
                fontSize = Tokens.Text.LabelMediumSize,
                fontWeight = FontWeight.Bold,
                color = LoyThemeColors.TextSecondary,
            )
            Spacer(Modifier.height(Tokens.Spacing.Sm))
            val weakGroups = listOf(
                pet.weakness.weakness3x to "3x",
                pet.weakness.weakness2x to "2x",
            )
            val resistGroups = listOf(
                pet.weakness.resistHalf to "0.5x",
                pet.weakness.resistQuarter to "0.25x",
            )
            val allWeak = weakGroups.flatMap { it.first }
            val allResist = resistGroups.flatMap { it.first }
            if (allWeak.isEmpty() && allResist.isEmpty()) {
                Text(
                    text = stringResource(R.string.online_battle_ready_weakness_empty),
                    fontSize = Tokens.Text.CaptionSecondarySize,
                    color = LoyThemeColors.TextTertiary,
                )
            } else {
                Column(verticalArrangement = Arrangement.spacedBy(Tokens.Spacing.Sm)) {
                    // 弱点（倍率降序 3x→2x；绿）
                    weakGroups.forEach { (types, mult) ->
                        if (types.isNotEmpty()) {
                            ReadyWeaknessBadgeRow(types = types, mult = mult, isWeakness = true)
                        }
                    }
                    // 抵抗（倍率升序 0.25x→0.5x；红）
                    resistGroups.reversed().forEach { (types, mult) ->
                        if (types.isNotEmpty()) {
                            ReadyWeaknessBadgeRow(types = types, mult = mult, isWeakness = false)
                        }
                    }
                }
            }

            // 特性（对齐 TraitSection：traitName != null 才渲染；描述现由桥接返回 null，仅展示名 + 占位）。
            pet.traitName?.let { trait ->
                Spacer(Modifier.height(Tokens.Spacing.Md))
                Text(
                    text = stringResource(R.string.online_battle_ready_trait),
                    fontSize = Tokens.Text.LabelMediumSize,
                    fontWeight = FontWeight.Bold,
                    color = LoyThemeColors.TextSecondary,
                )
                Spacer(Modifier.height(Tokens.Spacing.Xs))
                Row(verticalAlignment = Alignment.CenterVertically) {
                    Text("✦", color = Color(0xFFFFB300), fontSize = Tokens.Text.BodySize)
                    Spacer(Modifier.width(Tokens.Spacing.Sm))
                    Text(
                        text = trait,
                        fontSize = Tokens.Text.BodySecondarySize,
                        fontWeight = FontWeight.Bold,
                        color = LoyThemeColors.TextPrimary,
                    )
                }
            }

            // 携带技能（对齐 SkillListSection：TypeIcon + 名 + 能耗/属性/威力 + 描述 3 行截断）。
            Spacer(Modifier.height(Tokens.Spacing.Md))
            Text(
                text = stringResource(R.string.online_battle_ready_skills),
                fontSize = Tokens.Text.LabelMediumSize,
                fontWeight = FontWeight.Bold,
                color = LoyThemeColors.TextSecondary,
            )
            Spacer(Modifier.height(Tokens.Spacing.Sm))
            if (pet.skills.isEmpty()) {
                Text(
                    text = stringResource(R.string.online_battle_ready_skills_empty),
                    fontSize = Tokens.Text.CaptionSecondarySize,
                    color = LoyThemeColors.TextTertiary,
                )
            } else {
                Column(verticalArrangement = Arrangement.spacedBy(Tokens.Spacing.Sm)) {
                    pet.skills.forEach { skill ->
                        ReadySkillRow(skill = skill)
                    }
                }
            }
        }
    }
}

/** 弱点/抵抗徽章行（属性图标 + 倍率；被克红、抵抗绿）。
 *  v1.9 裁定：克制/抵抗色以参考端 type_matchup_grid.dart 为准（mult>1 被克=LoyThemeColors.Error #E84026、
 *  mult<1 抵抗=LoyThemeColors.Success #64BB5C）；此前「弱点绿 #43A047 / 抵抗红 Danger」极性与参考端相反，随裁定翻转并对齐。 */
@OptIn(androidx.compose.foundation.layout.ExperimentalLayoutApi::class)
@Composable
private fun ReadyWeaknessBadgeRow(
    types: List<String>,
    mult: String,
    isWeakness: Boolean,
) {
    val color = if (isWeakness) LoyThemeColors.Error else LoyThemeColors.Success
    androidx.compose.foundation.layout.FlowRow(
        horizontalArrangement = Arrangement.spacedBy(Tokens.Spacing.Sm),
        verticalArrangement = Arrangement.spacedBy(Tokens.Spacing.Sm),
    ) {
        types.forEach { t ->
            Surface(
                shape = RoundedCornerShape(Tokens.Radius.Md),
                color = MaterialTheme.colorScheme.onSurface.copy(alpha = 0.05f),
                border = androidx.compose.foundation.BorderStroke(
                    1.dp,
                    MaterialTheme.colorScheme.onSurface.copy(alpha = 0.12f),
                ),
            ) {
                Row(
                    verticalAlignment = Alignment.CenterVertically,
                    horizontalArrangement = Arrangement.spacedBy(Tokens.Spacing.Xs),
                    modifier = Modifier.padding(horizontal = Tokens.Spacing.Xs, vertical = Tokens.Spacing.Micro),
                ) {
                    TypeIcon(
                        type = t,
                        zhName = Tokens.Type.zhNames[t] ?: t,
                        size = 20.dp,
                    )
                    Text(
                        text = mult,
                        fontSize = Tokens.Text.CaptionSecondarySize,
                        fontWeight = FontWeight.Bold,
                        color = color,
                    )
                }
            }
        }
    }
}

/** 技能行（对齐 SkillListSection._SkillCard：图标 + 名 + 能耗★/属性标签/威力 + 描述 maxLines3）。 */
@Composable
private fun ReadySkillRow(skill: OnlineBattleViewModel.ReadySkillUi) {
    val isAttack = skill.category == "physical" || skill.category == "magical"
    val typeZh = Tokens.Type.zhNames[skill.type] ?: skill.type
    Surface(
        shape = RoundedCornerShape(Tokens.Radius.Md),
        color = MaterialTheme.colorScheme.onSurface.copy(alpha = 0.04f),
        modifier = Modifier.fillMaxWidth(),
    ) {
        Column(modifier = Modifier.padding(horizontal = Tokens.Spacing.Md, vertical = Tokens.Spacing.Sm)) {
            Row(verticalAlignment = Alignment.CenterVertically) {
                // 技能属性图标（灰底圆角；属性名非法时展示技能名首字占位，对齐 _SkillIcon 回退）。
                Box(
                    modifier = Modifier
                        .size(32.dp)
                        .clip(RoundedCornerShape(Tokens.Radius.Md))
                        .background(MaterialTheme.colorScheme.onSurface.copy(alpha = 0.08f)),
                    contentAlignment = Alignment.Center,
                ) {
                    if (skill.type.isNotBlank() && typeZh != skill.type) {
                        TypeIcon(type = skill.type, zhName = typeZh, size = 24.dp)
                    } else {
                        Text(
                            text = skill.name.firstOrNull()?.toString() ?: "?",
                            fontSize = Tokens.Text.BodySmallSize,
                            color = LoyThemeColors.TextTertiary,
                        )
                    }
                }
                Spacer(Modifier.width(Tokens.Spacing.Sm))
                Text(
                    text = skill.name,
                    fontSize = Tokens.Text.BodySecondarySize,
                    fontWeight = FontWeight.Bold,
                    color = LoyThemeColors.TextPrimary,
                    maxLines = 1,
                    overflow = TextOverflow.Ellipsis,
                    modifier = Modifier.weight(1f),
                )
                Column(horizontalAlignment = Alignment.End) {
                    // 能耗（参考端：energyCost != null 才显示星标；Android cost=0 视为无能耗）。
                    if (skill.cost > 0) {
                        Text(
                            text = "★${skill.cost}",
                            fontSize = Tokens.Text.TinySize,
                            color = Color(0xFF7B1FA2),
                        )
                    }
                    // 威力：攻击技能显示数字（0 → ?），非攻击显示 ——。
                    Text(
                        text = if (isAttack) {
                            if (skill.power > 0) stringResource(R.string.online_battle_ready_power, skill.power)
                            else stringResource(R.string.online_battle_ready_power_dash)
                        } else {
                            stringResource(R.string.online_battle_ready_power_dash)
                        },
                        fontSize = Tokens.Text.TinySize,
                        fontWeight = FontWeight.SemiBold,
                        color = if (isAttack) Color(0xFFC62828) else LoyThemeColors.TextTertiary,
                    )
                }
            }
            // 描述（参考端 description null 不渲染；Android 技能表有描述时展示，maxLines 3 截断）。
            // 2026-09-14 · p3-2c：改用 TermRichText 解析 `<desc_id=N>名词</>` 标记，命中名词可点击弹解释。
            // 本处原实现未指定 style（继承 LocalTextStyle，仅覆盖 fontSize / lineHeight / color），
            // 故用 LocalTextStyle.current.copy 等价还原这三个参数，保持字体继承与间距不变。
            if (skill.description.isNotBlank()) {
                Spacer(Modifier.height(Tokens.Spacing.Xs))
                TermRichText(
                    text = skill.description,
                    style = LocalTextStyle.current.copy(
                        fontSize = Tokens.Text.TinySize,
                        lineHeight = 13.sp,
                        color = LoyThemeColors.TextSecondary,
                    ),
                    maxLines = 3,
                    overflow = TextOverflow.Ellipsis,
                )
            }
        }
    }
}

/**
 * 解析性格名（支持中英文格式，如「固执 物攻+ 魔攻-」/「固执 attack+ magicAttack-」）
 * → (增强属性英文 key, 削弱属性英文 key)。
 * 对齐参考端 ReadyPage._parseNatureModifier（关键字匹配；null/空/无修正 → 中性）。
 * 六维 key 用英文（hp/attack/…，与 NATURE_OPTIONS 中英两套兼容）。
 */
private fun parseNatureModifier(nature: String): Pair<String?, String?> {
    if (nature.isBlank() || nature.contains("无修正") || nature == "中性" || nature == "无") return null to null
    // 中文与英文 stat 关键字（顺序敏感：magicAttack 需在 attack 前匹配？不 —— 匹配后缀 +/- 的独立 key）。
    val zhKeys = listOf("生命", "物攻", "魔攻", "物防", "魔防", "速度")
    val enKeys = listOf("hp", "attack", "magicAttack", "defense", "magicDefense", "speed")
    var inc: String? = null
    var dec: String? = null
    zhKeys.forEachIndexed { i, zh ->
        val en = enKeys[i]
        if (nature.contains("$zh+") || Regex("\\b$en\\+").containsMatchIn(nature)) inc = en
        if (nature.contains("$zh-") || Regex("\\b$en\\-").containsMatchIn(nature)) dec = en
    }
    return inc to dec
}

// ════════════════════════════════════════════════════════════════════
// 对战内容（服务端全量状态渲染）
// ════════════════════════════════════════════════════════════════════

@OptIn(ExperimentalMaterial3Api::class)
@Composable
private fun BattleContent(
    uiState: OnlineBattleViewModel.UiState,
    viewModel: OnlineBattleViewModel,
    reconnecting: Boolean = false,
) {
    val snapshot = uiState.snapshot
    if (snapshot == null) {
        CenterLoading(stringResource(R.string.online_battle_loading_battlefield))
        return
    }

    val my = snapshot.my
    val enemy = snapshot.enemy
    val currentMyPet = my?.pets?.getOrNull(my.currentIdx)
    val currentEnemyPet = enemy?.pets?.getOrNull(enemy.currentIdx)

    // B4（ADR-053 AD-5）：横竖屏双布局（工具行切换）。
    var landscape by androidx.compose.runtime.saveable.rememberSaveable { androidx.compose.runtime.mutableStateOf(false) }

    // ── RM-UI-006 动效：计划驱动（本回合事件 + 服务端权威判侧 → 按拍播放）──
    val motionController = rememberBattleMotionController()
    BattleMotionPlayer(
        controller = motionController,
        events = uiState.motionInput?.events,
        sideOfPet = uiState.motionInput?.sideOfPet,
    )

    Column(
        modifier = Modifier
            .fillMaxSize()
            .padding(horizontal = Tokens.Spacing.Md, vertical = Tokens.Spacing.Sm),
    ) {
        // ── B4 沉浸式：横屏顶栏双栏对称；竖屏敌栏在上 → 场地 → 我栏 ──
        var teamStatusSide by remember { mutableStateOf<Int?>(null) }
        var infoPetSide by remember { mutableStateOf<Int?>(null) }
        var infoPetIndex by remember { mutableIntStateOf(0) }
        if (landscape) {
            Row(
                horizontalArrangement = Arrangement.spacedBy(Tokens.Spacing.Sm),
                modifier = Modifier.fillMaxWidth(),
            ) {
                StageSideBar(
                    pet = currentMyPet?.toStagePetUi(),
                    sidePets = my?.pets?.map { it.toStagePetUi() } ?: emptyList(),
                    currentIndex = my?.currentIdx ?: -1,
                    isEnemy = false,
                    teamLabel = my?.playerName?.ifBlank { null } ?: "我方",
                    resonanceCooldown = my?.resonanceCooldown ?: 0,
                    onPick = {
                        infoPetSide = 0
                        infoPetIndex = my?.currentIdx ?: 0
                    },
                    onTeamStatus = { teamStatusSide = 0 },
                    modifier = Modifier.weight(1f),
                )
                StageSideBar(
                    pet = currentEnemyPet?.toStagePetUi(),
                    sidePets = enemy?.pets?.map { it.toStagePetUi() } ?: emptyList(),
                    currentIndex = enemy?.currentIdx ?: -1,
                    isEnemy = true,
                    teamLabel = enemy?.playerName?.ifBlank { null } ?: "对手",
                    resonanceCooldown = enemy?.resonanceCooldown ?: 0,
                    onPick = {
                        infoPetSide = 1
                        infoPetIndex = enemy?.currentIdx ?: 0
                    },
                    onTeamStatus = { teamStatusSide = 1 },
                    modifier = Modifier.weight(1f),
                )
            }
        } else {
            StageSideBar(
                pet = currentEnemyPet?.toStagePetUi(),
                sidePets = enemy?.pets?.map { it.toStagePetUi() } ?: emptyList(),
                currentIndex = enemy?.currentIdx ?: -1,
                isEnemy = true,
                teamLabel = enemy?.playerName?.ifBlank { null } ?: "对手",
                resonanceCooldown = enemy?.resonanceCooldown ?: 0,
                onPick = {
                    infoPetSide = 1
                    infoPetIndex = enemy?.currentIdx ?: 0
                },
                onTeamStatus = { teamStatusSide = 1 },
            )
        }
        BattleFieldArena(
            myPet = currentMyPet?.toStagePetUi(),
            enemyPet = currentEnemyPet?.toStagePetUi(),
            turn = snapshot.turn,
            weather = snapshot.weather,
            weatherTurns = snapshot.weatherTurns,
            landscape = landscape,
            onPickMy = {
                infoPetSide = 0
                infoPetIndex = my?.currentIdx ?: 0
            },
            onPickEnemy = {
                infoPetSide = 1
                infoPetIndex = enemy?.currentIdx ?: 0
            },
            modifier = if (landscape) {
                Modifier
                    .padding(top = Tokens.Spacing.Sm)
                    .weight(1f)
            } else {
                Modifier.padding(top = Tokens.Spacing.Sm)
            },
            motion = motionController.frame.value,
        )

        Spacer(Modifier.height(Tokens.Spacing.Sm))

        // 事件日志（弹性区；完整战报兜底保留 K-3）。
        BattleEventLog(
            logLines = snapshot.log,
            modifier = Modifier
                .weight(1f)
                .fillMaxWidth(),
        )

        Spacer(Modifier.height(Tokens.Spacing.Sm))

        if (!landscape) {
            StageSideBar(
                pet = currentMyPet?.toStagePetUi(),
                sidePets = my?.pets?.map { it.toStagePetUi() } ?: emptyList(),
                currentIndex = my?.currentIdx ?: -1,
                isEnemy = false,
                teamLabel = my?.playerName?.ifBlank { null } ?: "我方",
                resonanceCooldown = my?.resonanceCooldown ?: 0,
                onPick = {
                    infoPetSide = 0
                    infoPetIndex = my?.currentIdx ?: 0
                },
                onTeamStatus = { teamStatusSide = 0 },
            )
        }

        Spacer(Modifier.height(Tokens.Spacing.Sm))

        // 行动面板（OP1-13：传入装备共鸣魔法 kind，供背包 sheet 过滤与 armed 横幅文案）。
        ActionPanel(
            snapshot = snapshot,
            viewModel = viewModel,
            equippedResonanceKind = uiState.equippedResonanceKind,
        )

        // ── K-3 队伍状态弹层（六点入口；防泄露：敌技能不渲染）──
        val statusSide = teamStatusSide
        if (statusSide != null) {
            val side = if (statusSide == 0) my else enemy
            TeamStatusSheet(
                title = if (statusSide == 0) "我方队伍状态" else "敌方队伍状态",
                pets = side?.pets?.map { it.toBattlePetUi(isEnemy = statusSide == 1) } ?: emptyList(),
                currentIdx = side?.currentIdx ?: -1,
                onViewDetail = { idx ->
                    teamStatusSide = null
                    infoPetSide = statusSide
                    infoPetIndex = idx
                },
                onDismiss = { teamStatusSide = null },
            )
        }

        // ── K-3 精灵信息面板（中央信息面板等价；敌方仅名/属/状态，防泄露）──
        val infoSide = infoPetSide
        if (infoSide != null) {
            val side = if (infoSide == 0) my else enemy
            side?.pets?.getOrNull(infoPetIndex)?.let { infoPet ->
                PetInfoSheet(
                    pet = infoPet.toBattlePetUi(isEnemy = infoSide == 1),
                    isPlayer = infoSide == 0,
                    onSkillTap = {},
                    onDismiss = { infoPetSide = null },
                )
            }
        }
    }

    // 对手断线提示浮层（C4：对方 30s 宽限倒计时）。
    if (uiState.opponentDisconnected) {
        Surface(
            color = MaterialTheme.colorScheme.error.copy(alpha = 0.12f),
            modifier = Modifier
                .fillMaxWidth()
                .padding(horizontal = Tokens.Spacing.Md),
        ) {
            Text(
                text = stringResource(R.string.online_battle_reconnect_opponent_disconnected, uiState.opponentDisconnectedRemaining),
                fontSize = Tokens.Text.CaptionSize,
                color = MaterialTheme.colorScheme.error,
                modifier = Modifier.padding(Tokens.Spacing.Md),
            )
        }
    }

    // 断线重连浮层（C4：本方断线，30s 宽限倒计时 + 立即重连）。
    if (reconnecting) {
        // 倒计时独立订阅独立 StateFlow：每秒更新仅重组浮层内 Text，不触发整页重组。
        val reconnectRemaining by viewModel.reconnectRemaining.collectAsStateWithLifecycle()
        Surface(
            color = MaterialTheme.colorScheme.primary.copy(alpha = 0.08f),
            shape = RoundedCornerShape(Tokens.Radius.Lg),
            modifier = Modifier
                .fillMaxWidth()
                .padding(Tokens.Spacing.Md),
        ) {
            Column(
                modifier = Modifier.padding(Tokens.Spacing.Md),
                horizontalAlignment = Alignment.CenterHorizontally,
            ) {
                Text(
                    text = stringResource(R.string.online_battle_reconnect_self_disconnected, reconnectRemaining),
                    fontSize = Tokens.Text.BodySecondarySize,
                    fontWeight = FontWeight.SemiBold,
                    color = LoyThemeColors.Primary,
                )
                Spacer(Modifier.height(Tokens.Spacing.Sm))
                Button(
                    onClick = { viewModel.reconnectNow() },
                    shape = RoundedCornerShape(Tokens.Radius.Pill),
                ) {
                    Text(stringResource(R.string.online_battle_reconnect_now))
                }
            }
        }
    }
}

/** 后备精灵小标（存活/阵亡 + HP 比例色条）。 */
@Composable
private fun BenchChip(name: String, fainted: Boolean, hpFraction: Float) {
    val color = when {
        fainted -> MaterialTheme.colorScheme.onSurface.copy(alpha = 0.2f)
        hpFraction > 0.5f -> Tokens.BattleState.Positive
        hpFraction > 0.2f -> Tokens.BattleState.Stun
        else -> Tokens.BattleState.Negative
    }
    Column(
        horizontalAlignment = Alignment.CenterHorizontally,
        modifier = Modifier
            .clip(RoundedCornerShape(Tokens.Radius.Md))
            .background(MaterialTheme.colorScheme.surfaceVariant.copy(alpha = 0.4f))
            .padding(horizontal = Tokens.Spacing.Md, vertical = Tokens.Spacing.Sm),
    ) {
        Text(
            text = name,
            fontSize = Tokens.Text.CaptionSecondarySize,
            maxLines = 1,
            overflow = TextOverflow.Ellipsis,
            color = if (fainted) LoyThemeColors.TextTertiary else LoyThemeColors.TextPrimary,
        )
        Spacer(Modifier.height(Tokens.Spacing.Chip))
        Box(
            modifier = Modifier
                .width(48.dp)
                .height(4.dp)
                .clip(RoundedCornerShape(Tokens.Radius.Sm))
                .background(color.copy(alpha = 0.3f)),
        ) {
            Box(
                modifier = Modifier
                    .fillMaxHeight()
                    .fillMaxWidth(hpFraction.coerceIn(0f, 1f))
                    .clip(RoundedCornerShape(Tokens.Radius.Sm))
                    .background(color),
            )
        }
    }
}

/** 行动面板：技能（含共鸣/明暗分支）+ 换人 + 背包 + 投降。 */
@OptIn(ExperimentalMaterial3Api::class)
@Composable
private fun ActionPanel(
    snapshot: OnlineBattleViewModel.OnlineBattleSnapshot,
    viewModel: OnlineBattleViewModel,
    /** 我方装备的共鸣魔法 kind（进化/愿力/光合；null = 未携带/未知 → 背包 sheet 全列兜底）。 */
    equippedResonanceKind: String?,
) {
    val my = snapshot.my
    val currentMyPet = my?.pets?.getOrNull(my.currentIdx)
    // OP1-13（2026-09-03）：armed 共鸣由「背包 sheet 选择」设值（对齐 Flutter armedResonance 三值），
    // 非 Boolean toggle——armed 显示 3 种横幅（光合绿/进化紫/愿力 teal）+ 红「取消」chip。
    var armedResonance by remember { mutableStateOf<String?>(null) }
    var showBackpack by remember { mutableStateOf(false) }
    var showSwitchSheet by remember { mutableStateOf(false) }
    var pendingChoiceSkill by remember { mutableStateOf<LegalSkillChoice?>(null) }
    // OP1-5（2026-09-03）：两步式回合对齐 Flutter —— 点技能仅标记选中（selectedSkillId），
    // 经「结束回合」聚合提交；换人经 sheet 选中后确认提交。选中态不跨回合（awaitingAction 变化即清空）。
    var selectedSkillId by remember { mutableStateOf<String?>(null) }
    var selectedSwitchPetId by remember { mutableStateOf<String?>(null) }
    val context = LocalContext.current

    // 共鸣可用性（对齐 Flutter canResonance = usesLeft > 0 && cooldown == 0 && !isWaiting）。
    val resonanceUsesLeft = my?.resonanceUsesLeft ?: 0
    val resonanceCooldown = my?.resonanceCooldown ?: 0
    val canResonance = snapshot.awaitingAction && resonanceUsesLeft > 0 && resonanceCooldown == 0
    // 是否有共鸣状态（装备携带 / 服务端仍报告剩余次数或冷却）→ 背包按钮是否显示。
    val hasResonance = equippedResonanceKind != null || resonanceUsesLeft > 0 || resonanceCooldown > 0

    // 暂停中：强制换人 / 分支进化 → 弹窗，普通技能面板禁用。
    val pendingSwitch = snapshot.pendingSwitch
    val pendingEvolution = snapshot.pendingEvolution
    // OP1-5：字符串在 @Composable 上下文预取（onClick lambda 为非 @Composable，不能内联 stringResource）。
    val selectFirstHint = stringResource(R.string.online_battle_action_select_first)

    // OP1-5：等待对手（awaitingAction=false，即已提交等待服务端结算/对手操作）时清空选中态，
    // 避免下一回合残留上一回合的选中技能/换人/共鸣（对齐 Flutter resetActionSelection）。
    LaunchedEffect(snapshot.awaitingAction) {
        if (!snapshot.awaitingAction) {
            selectedSkillId = null
            selectedSwitchPetId = null
            armedResonance = null
        }
    }

    Column {
        if (pendingSwitch != null) {
            // 强制换人弹窗（对齐本地 BattleScreen 强制换人 AlertDialog）。
            val alivePets = pendingSwitch.aliveIndices.mapNotNull { my?.pets?.getOrNull(it) }
            AlertDialog(
                onDismissRequest = {},
                title = { Text(stringResource(R.string.online_battle_switch_force_title, stringResource(if (pendingSwitch.source == "faint") R.string.online_battle_switch_faint else R.string.online_battle_switch_switch))) },
                text = {
                    Column {
                        alivePets.forEach { pet ->
                            Card(
                                onClick = {
                                    viewModel.chooseSwitchPet(pet.instanceId.toString())
                                },
                                shape = RoundedCornerShape(Tokens.Radius.Ctrl),
                                colors = CardDefaults.cardColors(
                                    containerColor = MaterialTheme.colorScheme.surface,
                                ),
                                modifier = Modifier.fillMaxWidth().padding(vertical = Tokens.Spacing.Xs),
                            ) {
                                Text(
                                    pet.name,
                                    modifier = Modifier.padding(Tokens.Spacing.Md),
                                    fontSize = Tokens.Text.BodySmallSize,
                                )
                            }
                        }
                        if (alivePets.isEmpty()) {
                            Text(stringResource(R.string.online_battle_switch_no_available), fontSize = Tokens.Text.CaptionSize, color = LoyThemeColors.TextTertiary)
                        }
                    }
                },
                confirmButton = {},
            )
        } else if (pendingEvolution != null) {
            AlertDialog(
                onDismissRequest = {},
                title = { Text(stringResource(R.string.online_battle_evolution_title)) },
                text = {
                    Column {
                        pendingEvolution.directions.forEachIndexed { index, dir ->
                            Card(
                                onClick = { viewModel.chooseEvolutionDirection(index) },
                                shape = RoundedCornerShape(Tokens.Radius.Ctrl),
                                colors = CardDefaults.cardColors(
                                    containerColor = MaterialTheme.colorScheme.surface,
                                ),
                                modifier = Modifier.fillMaxWidth().padding(vertical = Tokens.Spacing.Xs),
                            ) {
                                Text(
                                    dir,
                                    modifier = Modifier.padding(Tokens.Spacing.Md),
                                    fontSize = Tokens.Text.BodySmallSize,
                                )
                            }
                        }
                    }
                },
                confirmButton = {},
            )
        } else {
            // ── 技能区（OP1-5 两步式：点击技能仅标记选中，经「结束回合」聚合提交） ──
            if (!snapshot.awaitingAction) {
                // 等待对手提交（对齐 Flutter isWaiting → _WaitingHint「等待对手提交操作...」）。
                Row(verticalAlignment = Alignment.CenterVertically) {
                    CircularProgressIndicator(modifier = Modifier.size(14.dp), strokeWidth = 2.dp)
                    Spacer(Modifier.width(Tokens.Spacing.Sm))
                    Text(
                        text = stringResource(R.string.online_battle_action_waiting_opponent),
                        fontSize = Tokens.Text.CaptionSize,
                        color = LoyThemeColors.TextSecondary,
                    )
                }
            } else if (currentMyPet == null || currentMyPet.fainted) {
                Text(
                    text = stringResource(R.string.online_battle_action_cannot_act),
                    fontSize = Tokens.Text.CaptionSize,
                    color = LoyThemeColors.TextTertiary,
                )
            } else if (currentMyPet.skills.isEmpty()) {
                Text(
                    text = stringResource(R.string.online_battle_action_no_skill),
                    fontSize = Tokens.Text.CaptionSize,
                    color = LoyThemeColors.TextTertiary,
                )
            } else {
                // OP1-13：共鸣 armed 横幅（对齐 Flutter _buildWish/Evolution/PhotosynthesisCancelChip：
                // 光合治愈绿 / 进化之力紫 / 愿力强化 teal 文案 + 红「取消」chip 清除 armed）。
                armedResonance?.let { kind ->
                    ResonanceArmedBanner(kind = kind, onCancel = { armedResonance = null })
                    Spacer(Modifier.height(Tokens.Spacing.Sm))
                }
                Row(horizontalArrangement = Arrangement.spacedBy(Tokens.Spacing.Md)) {
                    // 愿力强化 armed 时：首个非「聚能」技能槽视觉替换为「愿力冲击」（紫色+bolt），
                    // 但仍保留原技能 id 供选中/提交（对齐 Flutter ap:313-329 + _WishStrikeButton）。
                    var firstCarrySeen = false
                    currentMyPet.skills.forEach { skill ->
                        val isCarry = skill.label != "聚能"
                        val isWishStrike = armedResonance == OnlineBattleViewModel.RESONANCE_WISH &&
                            isCarry && !firstCarrySeen
                        if (isCarry) firstCarrySeen = true
                        if (isWishStrike) {
                            WishStrikeSkillButton(
                                selected = selectedSkillId == skill.id,
                                enabled = currentMyPet.energy >= skill.energyCost,
                                onClick = {
                                    // 两步式：与普通技能一致仅 toggle 选中态（以原技能 id 选中）。
                                    selectedSkillId = if (selectedSkillId == skill.id) null else skill.id
                                },
                                modifier = Modifier.weight(1f),
                            )
                        } else {
                            BattleSkillButton(
                                label = skill.label,
                                power = skill.power,
                                type = skill.type,
                                category = skill.category,
                                energyCost = skill.energyCost,
                                currentEnergy = currentMyPet.energy,
                                // ADR-294 三态：能耗不足仍可点，点击只弹提示、不选中
                                enabled = true,
                                morphBadgeText = skill.morphFrom?.let { from ->
                                    stringResource(R.string.battle_skill_morphed, from)
                                },
                                onInsufficient = {
                                    Toast.makeText(
                                        context,
                                        context.getString(R.string.battle_energy_insufficient),
                                        Toast.LENGTH_SHORT,
                                    ).show()
                                },
                                onClick = {
                                    // 两步式：点技能仅 toggle 选中态（可换选/取消），不立即发送；
                                    // E8 明暗分支在「结束回合」提交时判定弹出（对齐 battle_page._submitAction）。
                                    selectedSkillId = if (selectedSkillId == skill.id) null else skill.id
                                },
                                selected = selectedSkillId == skill.id,
                                modifier = Modifier.weight(1f),
                            )
                        }
                    }
                }
                Spacer(Modifier.height(Tokens.Spacing.Sm))
                // 结束回合：聚合提交（对齐 Flutter BattleField「回合结束」按钮 + _submitAction）。
                Button(
                    onClick = {
                        // 换人优先（对齐 _submitAction：选了换人则不提交技能）；
                        // 本设计换人经 sheet 选中+确认即提交，此处仅处理技能或提示。
                        val skillId = selectedSkillId
                        if (skillId == null) {
                            Toast.makeText(
                                context,
                                selectFirstHint,
                                Toast.LENGTH_SHORT,
                            ).show()
                            return@Button
                        }
                        val legal = snapshot.legalSkillChoices
                            .firstOrNull { it.skillId == skillId && it.choices.isNotEmpty() }
                        if (legal != null) {
                            // E8 选择技能：强制弹明/暗分支（不可关闭），选择后带 use_resonance/分支提交。
                            pendingChoiceSkill = legal
                        } else {
                            viewModel.chooseSkill(skillId, useResonance = armedResonance != null)
                            selectedSkillId = null
                            armedResonance = null
                        }
                    },
                    shape = RoundedCornerShape(Tokens.Radius.Pill),
                    colors = ButtonDefaults.buttonColors(containerColor = LoyThemeColors.Primary),
                    modifier = Modifier
                        .fillMaxWidth()
                        .height(44.dp),
                ) {
                    Text(
                        text = stringResource(R.string.online_battle_action_end_turn),
                        fontSize = Tokens.Text.TitleSmallSize,
                        fontWeight = FontWeight.SemiBold,
                    )
                }
            }

            Spacer(Modifier.height(Tokens.Spacing.Sm))

            // 换人 / 背包 / 投降 操作行。
            Row(
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.spacedBy(Tokens.Spacing.Sm),
            ) {
                // 换人（OP1-13：共鸣独立化后不再受 armed 阻塞，对齐 Flutter canSwitch && !isWaiting）。
                OutlinedButton(
                    onClick = { showSwitchSheet = true },
                    enabled = snapshot.awaitingAction,
                    shape = RoundedCornerShape(Tokens.Radius.Md),
                ) {
                    Text(stringResource(R.string.online_battle_action_switch), fontSize = Tokens.Text.BodySecondarySize)
                }
                // 背包（OP1-13：共鸣入口改为「背包」按钮 → 共鸣魔法 sheet，对齐 Flutter _ActionButton
                // backpack + showResonanceMagicSheet；仅装备携带/服务端有次数时才显示）。
                if (hasResonance) {
                    OutlinedButton(
                        onClick = { showBackpack = true },
                        enabled = canResonance,
                        shape = RoundedCornerShape(Tokens.Radius.Md),
                    ) {
                        Icon(
                            Icons.Filled.AutoAwesome,
                            contentDescription = null,
                            modifier = Modifier.size(16.dp),
                        )
                        Spacer(Modifier.width(Tokens.Spacing.Xs))
                        Text(stringResource(R.string.online_battle_resonance_backpack), fontSize = Tokens.Text.BodySecondarySize)
                    }
                }
                OutlinedButton(
                    onClick = { viewModel.forfeit() },
                    shape = RoundedCornerShape(Tokens.Radius.Md),
                    colors = ButtonDefaults.outlinedButtonColors(
                        contentColor = MaterialTheme.colorScheme.error,
                    ),
                ) {
                    Text(stringResource(R.string.online_battle_action_forfeit), fontSize = Tokens.Text.BodySecondarySize)
                }
            }
        }
    }

    // 换人底部弹窗（我方存活非当前精灵；OP1-5：点卡片仅选中 → 底部「确认换入」提交，防误触）。
    if (showSwitchSheet) {
        val alivePets = my?.pets?.filterIndexed { idx, p -> idx != my.currentIdx && !p.fainted }.orEmpty()
        ModalBottomSheet(onDismissRequest = {
            showSwitchSheet = false
            selectedSwitchPetId = null
        }) {
            Column(modifier = Modifier.padding(bottom = Tokens.Spacing.Xxl)) {
                Text(
                    text = stringResource(R.string.online_battle_switch_select),
                    fontSize = Tokens.Text.TitleMediumSize,
                    fontWeight = FontWeight.Medium,
                    modifier = Modifier.padding(horizontal = Tokens.Spacing.Md, vertical = Tokens.Spacing.Sm),
                )
                if (alivePets.isEmpty()) {
                    Text(
                        text = stringResource(R.string.online_battle_switch_no_available),
                        fontSize = Tokens.Text.CaptionSize,
                        color = LoyThemeColors.TextTertiary,
                        modifier = Modifier.padding(Tokens.Spacing.Md),
                    )
                } else {
                    alivePets.forEach { pet ->
                        val petKey = pet.instanceId.toString()
                        val selected = selectedSwitchPetId == petKey
                        Card(
                            onClick = { selectedSwitchPetId = petKey },
                            shape = RoundedCornerShape(Tokens.Radius.Ctrl),
                            colors = CardDefaults.cardColors(
                                containerColor = if (selected) LoyThemeColors.Primary.copy(alpha = 0.12f)
                                else MaterialTheme.colorScheme.surface,
                            ),
                            border = if (selected) {
                                androidx.compose.foundation.BorderStroke(1.5.dp, LoyThemeColors.Primary)
                            } else {
                                null
                            },
                            modifier = Modifier
                                .fillMaxWidth()
                                .padding(horizontal = Tokens.Spacing.Md, vertical = Tokens.Spacing.Xs),
                        ) {
                            Row(
                                modifier = Modifier.padding(Tokens.Spacing.Md),
                                verticalAlignment = Alignment.CenterVertically,
                            ) {
                                Text(pet.name, fontSize = Tokens.Text.TitleSmallSize, fontWeight = FontWeight.Medium)
                                Spacer(Modifier.weight(1f))
                                Text(
                                    text = "HP ${pet.hp}/${pet.maxHp}",
                                    fontSize = Tokens.Text.CaptionSize,
                                    color = LoyThemeColors.TextSecondary,
                                )
                                if (selected) {
                                    Spacer(Modifier.width(Tokens.Spacing.Sm))
                                    Text("●", color = LoyThemeColors.Primary, fontSize = Tokens.Text.BodySmallSize)
                                }
                            }
                        }
                    }
                }
                if (alivePets.isNotEmpty()) {
                    Spacer(Modifier.height(Tokens.Spacing.Sm))
                    Button(
                        onClick = {
                            selectedSwitchPetId?.let {
                                // 确认换入：sheet 确认即提交（对齐 Flutter _handleSwitchPet：换人直接提交，
                                // 且 armed 共鸣独立化不阻塞换人 —— 换人携带 useResonance = armedResonance != null）。
                                viewModel.switchPet(it, useResonance = armedResonance != null)
                            }
                            showSwitchSheet = false
                            selectedSwitchPetId = null
                            // 提交后清空技能选中与共鸣武装（共鸣随换人动作消费，对齐 resetActionSelection）。
                            selectedSkillId = null
                            armedResonance = null
                        },
                        enabled = selectedSwitchPetId != null,
                        shape = RoundedCornerShape(Tokens.Radius.Pill),
                        modifier = Modifier
                            .fillMaxWidth()
                            .padding(horizontal = Tokens.Spacing.Md),
                    ) {
                        Text(stringResource(R.string.online_battle_confirm_switch), fontSize = Tokens.Text.BodySmallSize)
                    }
                }
            }
        }
    }

    // 共鸣魔法背包 sheet（OP1-13：对齐 Flutter showResonanceMagicSheet + rms:49-283——
    // 标题「共鸣魔法（背包）」+ 剩余次数/冷却提示 + 按装备过滤单行（未知装备兜底全列）。
    if (showBackpack) {
        ResonanceBackpackSheetOnline(
            usesLeft = resonanceUsesLeft,
            cooldown = resonanceCooldown,
            canUse = canResonance,
            equippedKind = equippedResonanceKind,
            onSelect = { kind ->
                armedResonance = kind
                showBackpack = false
            },
            onDismiss = { showBackpack = false },
        )
    }

    // 明/暗分支选择弹窗（E8 选择系统；OP1-5：由「结束回合」提交触发，分支提交带 armed 共鸣 + 清空选中）。
    pendingChoiceSkill?.let { legal ->
        AlertDialog(
            // OP1-14（2026-09-03）：强制选择不可关闭（onDismissRequest 空实现 = 不可点遮罩/系统返回
            // 关闭），对齐 Flutter skill_choice_sheet isDismissible:false + PopScope(canPop:false)。
            onDismissRequest = {},
            title = { Text(stringResource(R.string.online_battle_skill_choice_title)) },
            text = {
                Column {
                    legal.choices.forEach { choice ->
                        val desc = when (choice) {
                            "light" -> legal.lightDescription
                            "dark" -> legal.darkDescription
                            else -> null
                        }
                        Card(
                            onClick = {
                                viewModel.chooseSkill(legal.skillId, useResonance = armedResonance != null, skillChoice = choice)
                                pendingChoiceSkill = null
                                selectedSkillId = null
                                armedResonance = null
                            },
                            shape = RoundedCornerShape(Tokens.Radius.Ctrl),
                            colors = CardDefaults.cardColors(containerColor = MaterialTheme.colorScheme.surface),
                            modifier = Modifier.fillMaxWidth().padding(vertical = Tokens.Spacing.Xs),
                        ) {
                            Column(modifier = Modifier.padding(Tokens.Spacing.Md)) {
                                Text(
                                    text = if (choice == "light") stringResource(R.string.online_battle_skill_choice_light) else stringResource(R.string.online_battle_skill_choice_dark),
                                    fontSize = Tokens.Text.TitleSmallSize,
                                    fontWeight = FontWeight.SemiBold,
                                )
                                if (!desc.isNullOrBlank()) {
                                    Text(
                                        text = desc,
                                        fontSize = Tokens.Text.CaptionSecondarySize,
                                        color = LoyThemeColors.TextSecondary,
                                    )
                                }
                            }
                        }
                    }
                    // 底部提示（对齐 scs:164-176「点击即选择并关闭」）。
                    Spacer(Modifier.height(Tokens.Spacing.Sm))
                    Text(
                        text = stringResource(R.string.online_battle_skill_choice_hint),
                        fontSize = Tokens.Text.CaptionSecondarySize,
                        color = LoyThemeColors.TextTertiary,
                    )
                }
            },
            confirmButton = {},
        )
    }
}

// ════════════════════════════════════════════════════════════════════
// OP1-13：共鸣魔法 armed 横幅 / 背包 sheet / 愿力冲击（对齐 battle_feature
// action_panel.dart ap:146-151/169-277/313-329/821-851 + resonance_magic_sheet.dart rms:49-283）
// ════════════════════════════════════════════════════════════════════

/** 全部已上线共鸣魔法 kind（装备未知/未携带时背包兜底全列，对齐 rms:86-138 showPhotosynthesis/showEvolution/showWish）。 */
private val ALL_RESONANCE_KINDS = listOf(
    OnlineBattleViewModel.RESONANCE_PHOTOSYNTHESIS_HEAL,
    OnlineBattleViewModel.RESONANCE_EVOLUTION,
    OnlineBattleViewModel.RESONANCE_WISH,
)

/** 共鸣魔法 kind → 主题色（光合治愈绿=Positive / 进化之力紫 / 愿力强化 teal；与本地 BattleScreen resonanceEntryFor 一致）。 */
private fun resonanceColor(kind: String): Color = when (kind) {
    OnlineBattleViewModel.RESONANCE_PHOTOSYNTHESIS_HEAL -> Tokens.BattleState.Positive
    OnlineBattleViewModel.RESONANCE_EVOLUTION -> Color(0xFF9C27B0)
    else -> Color(0xFF009688) // wish
}

/** 共鸣魔法 kind → 兜底图标（webp 缺失/加载失败时降级 + armed 横幅图标）。 */
private fun resonanceIcon(kind: String): ImageVector = when (kind) {
    OnlineBattleViewModel.RESONANCE_PHOTOSYNTHESIS_HEAL -> Icons.Filled.Favorite
    OnlineBattleViewModel.RESONANCE_EVOLUTION -> Icons.Filled.AutoAwesome
    else -> Icons.Filled.Bolt
}

/** 共鸣魔法 kind → 图标资源 skill_id（webp 位于 assets/icons/resonance_magics/{skillId}.webp，对齐 rms:38-40）。 */
private fun resonanceIconSkillId(kind: String): Int? = when (kind) {
    OnlineBattleViewModel.RESONANCE_PHOTOSYNTHESIS_HEAL -> 7010010
    OnlineBattleViewModel.RESONANCE_WISH -> 7010020
    OnlineBattleViewModel.RESONANCE_EVOLUTION -> 7010070
    else -> null
}

/** 共鸣魔法 kind → 中文名 string 资源。 */
private fun resonanceNameRes(kind: String): Int = when (kind) {
    OnlineBattleViewModel.RESONANCE_PHOTOSYNTHESIS_HEAL -> R.string.online_battle_resonance_name_photosynthesis
    OnlineBattleViewModel.RESONANCE_EVOLUTION -> R.string.online_battle_resonance_name_evolution
    else -> R.string.online_battle_resonance_name_wish
}

/** 共鸣魔法 kind → 背包行效果副标题 string 资源（对齐 rms:97-137 subtitle）。 */
private fun resonanceSubtitleRes(kind: String): Int = when (kind) {
    OnlineBattleViewModel.RESONANCE_PHOTOSYNTHESIS_HEAL -> R.string.online_battle_resonance_sub_photosynthesis
    OnlineBattleViewModel.RESONANCE_EVOLUTION -> R.string.online_battle_resonance_sub_evolution
    else -> R.string.online_battle_resonance_sub_wish
}

/** 共鸣魔法 kind → armed 横幅文案 string 资源（对齐 ap:169-277 三文案）。 */
private fun resonanceBannerRes(kind: String): Int = when (kind) {
    OnlineBattleViewModel.RESONANCE_PHOTOSYNTHESIS_HEAL -> R.string.online_battle_resonance_banner_photosynthesis
    OnlineBattleViewModel.RESONANCE_EVOLUTION -> R.string.online_battle_resonance_banner_evolution
    else -> R.string.online_battle_resonance_banner_wish
}

/**
 * 共鸣魔法 armed 横幅（对齐 Flutter _buildWishCancelChip / _buildEvolutionCancelChip /
 * _buildPhotosynthesisHealCancelChip ap:146-151/169-277）：
 * kind 色 icon + 「XX已就绪 — …」文案 + 红「取消」chip（点击清除 armed）。
 */
@Composable
private fun ResonanceArmedBanner(
    kind: String,
    onCancel: () -> Unit,
) {
    val color = resonanceColor(kind)
    val shape = RoundedCornerShape(Tokens.Radius.Md)
    Row(
        verticalAlignment = Alignment.CenterVertically,
        modifier = Modifier
            .fillMaxWidth()
            .clip(shape)
            .background(color.copy(alpha = 0.08f))
            .border(width = 0.5.dp, color = color.copy(alpha = 0.3f), shape = shape)
            .padding(horizontal = Tokens.Spacing.Sm, vertical = Tokens.Spacing.Xs),
    ) {
        Icon(
            resonanceIcon(kind),
            contentDescription = null,
            tint = color,
            modifier = Modifier.size(12.dp),
        )
        Spacer(Modifier.width(Tokens.Spacing.Xs))
        Text(
            text = stringResource(resonanceBannerRes(kind)),
            fontSize = Tokens.Text.TinySize,
            fontWeight = FontWeight.Bold,
            color = color,
            maxLines = 1,
            overflow = TextOverflow.Ellipsis,
            modifier = Modifier.weight(1f),
        )
        // 红「取消」chip（对齐 Flutter _CancelChip ap:821-851）。
        Box(
            modifier = Modifier
                .clip(RoundedCornerShape(Tokens.Radius.Sm))
                .background(Color(0x1AF44336))
                .border(0.5.dp, Color(0x66F44336), RoundedCornerShape(Tokens.Radius.Sm))
                .clickable(onClick = onCancel)
                .padding(horizontal = Tokens.Spacing.Sm, vertical = Tokens.Spacing.Chip),
        ) {
            Row(verticalAlignment = Alignment.CenterVertically) {
                Icon(
                    Icons.Filled.Close,
                    contentDescription = null,
                    tint = Color(0xFFF44336),
                    modifier = Modifier.size(10.dp),
                )
                Spacer(Modifier.width(Tokens.Spacing.Chip))
                Text(
                    text = stringResource(R.string.online_battle_resonance_cancel),
                    fontSize = Tokens.Text.TinySize,
                    color = Color(0xFFF44336),
                )
            }
        }
    }
}

/**
 * 愿力冲击技能按钮（wish armed 时首个非「聚能」技能槽的视觉替换，对齐 Flutter
 * _WishStrikeButton ap:711-819：紫色 + bolt + 「愿力冲击/血脉技能」）——
 * 点击仍以**原技能 id** 进入选中态（引擎层负责替换为愿力冲击）。
 */
@Composable
private fun WishStrikeSkillButton(
    selected: Boolean,
    enabled: Boolean,
    onClick: () -> Unit,
    modifier: Modifier = Modifier,
) {
    val strikeColor = Color(0xFF7B1FA2) // 血脉技能主题紫（对齐 Flutter Colors.purple）
    Button(
        onClick = onClick,
        enabled = enabled,
        shape = RoundedCornerShape(Tokens.Radius.Md),
        colors = ButtonDefaults.buttonColors(
            containerColor = strikeColor.copy(alpha = if (selected) 0.18f else 0.10f),
            contentColor = if (enabled) strikeColor else MaterialTheme.colorScheme.onSurface.copy(alpha = 0.25f),
            disabledContainerColor = MaterialTheme.colorScheme.onSurface.copy(alpha = 0.06f),
        ),
        border = if (selected) {
            androidx.compose.foundation.BorderStroke(2.dp, strikeColor)
        } else {
            null
        },
        modifier = modifier.height(52.dp),
    ) {
        Column(horizontalAlignment = Alignment.CenterHorizontally) {
            Icon(
                Icons.Filled.Bolt,
                contentDescription = null,
                modifier = Modifier.size(14.dp),
            )
            Text(
                text = stringResource(R.string.online_battle_resonance_wish_strike_name),
                fontSize = Tokens.Text.CaptionSecondarySize,
                fontWeight = FontWeight.Bold,
                maxLines = 1,
                overflow = TextOverflow.Ellipsis,
            )
            Text(
                text = stringResource(R.string.online_battle_resonance_wish_strike_sub),
                fontSize = Tokens.Text.TinySize,
                color = if (enabled) strikeColor.copy(alpha = 0.7f)
                else MaterialTheme.colorScheme.onSurface.copy(alpha = 0.3f),
                maxLines = 1,
            )
        }
    }
}

/**
 * 共鸣魔法背包弹窗（对齐 Flutter showResonanceMagicSheet / rms:49-283）：
 * 标题「共鸣魔法（背包）」+ 剩余次数/冷却提示；行按装备过滤（equippedKind 非空仅列该种，
 * 未知兜底全列）；行 = 图标（webp 优先，缺失降级 kind 图标）+ 中文名 + 效果副标题。
 */
@OptIn(ExperimentalMaterial3Api::class)
@Composable
private fun ResonanceBackpackSheetOnline(
    usesLeft: Int,
    cooldown: Int,
    canUse: Boolean,
    equippedKind: String?,
    onSelect: (String) -> Unit,
    onDismiss: () -> Unit,
) {
    // 装备过滤：装备 kind 合法（三值之一）仅列该种；未知/未携带兜底全列（对齐 rms:86-138 equippedMagic 三布尔）。
    val knownEquipped = equippedKind?.takeIf { it in ALL_RESONANCE_KINDS }
    val kinds = if (knownEquipped != null) listOf(knownEquipped) else ALL_RESONANCE_KINDS
    ModalBottomSheet(onDismissRequest = onDismiss) {
        Column {
            ListItem(
                headlineContent = {
                    Text(
                        text = stringResource(R.string.online_battle_resonance_backpack_title),
                        fontWeight = FontWeight.SemiBold,
                    )
                },
                supportingContent = {
                    Text(
                        text = stringResource(R.string.online_battle_resonance_remaining, usesLeft),
                        fontSize = Tokens.Text.CaptionSize,
                        color = LoyThemeColors.TextSecondary,
                    )
                },
            )
            kinds.forEach { kind ->
                ResonanceMagicOptionRow(
                    kind = kind,
                    enabled = canUse,
                    onTap = { onSelect(kind) },
                )
            }
            // 冷却/用尽提示（按钮已按 canResonance 禁用，正常不会走到；防御性兜底对齐 rms:149-161）。
            if (!canUse) {
                Spacer(Modifier.height(Tokens.Spacing.Sm))
                Text(
                    text = if (cooldown > 0) {
                        stringResource(R.string.online_battle_resonance_cooling, cooldown)
                    } else {
                        stringResource(R.string.online_battle_resonance_used_up)
                    },
                    fontSize = Tokens.Text.CaptionSize,
                    color = LoyThemeColors.TextSecondary,
                    modifier = Modifier.padding(horizontal = Tokens.Spacing.Md, vertical = Tokens.Spacing.Xs),
                )
            }
            Spacer(Modifier.height(Tokens.Spacing.Sm))
        }
    }
}

/** 共鸣魔法背包行（对齐 Flutter _MagicOption：44 圆形图标 + 名/副标题 + 箭头；webp 缺失降级图标）。 */
@OptIn(ExperimentalMaterial3Api::class)
@Composable
private fun ResonanceMagicOptionRow(
    kind: String,
    enabled: Boolean,
    onTap: () -> Unit,
) {
    val color = resonanceColor(kind)
    val name = stringResource(resonanceNameRes(kind))
    val assetSkillId = resonanceIconSkillId(kind)
    ListItem(
        leadingContent = {
            Box(
                contentAlignment = Alignment.Center,
                modifier = Modifier
                    .size(40.dp)
                    .clip(CircleShape)
                    .background(color.copy(alpha = 0.1f)),
            ) {
                // 底座：kind 色图标（webp 未加载/缺失时可见 = 降级路径）。
                Icon(resonanceIcon(kind), contentDescription = null, tint = color, modifier = Modifier.size(22.dp))
                // 上层：优先 webp 图标（rms:236-249 iconAssetPath），Coil 加载失败时不绘制露出底座。
                if (assetSkillId != null) {
                    AsyncImage(
                        model = "asset:///icons/resonance_magics/$assetSkillId.webp",
                        contentDescription = name,
                        modifier = Modifier
                            .size(36.dp)
                            .clip(CircleShape),
                    )
                }
            }
        },
        headlineContent = { Text(name) },
        supportingContent = {
            Text(
                text = stringResource(resonanceSubtitleRes(kind)),
                fontSize = Tokens.Text.CaptionSize,
            )
        },
        trailingContent = {
            Icon(
                imageVector = if (enabled) Icons.Filled.ChevronRight else Icons.Default.Block,
                contentDescription = null,
                tint = if (enabled) color else Color(0xFF9E9E9E),
                modifier = Modifier.size(16.dp),
            )
        },
        modifier = Modifier.clickable(enabled = enabled) { onTap() },
    )
}

// ════════════════════════════════════════════════════════════════════
// 结算 / 错误 / 加载
// ════════════════════════════════════════════════════════════════════

@Composable
private fun EndedContent(
    uiState: OnlineBattleViewModel.UiState,
    viewModel: OnlineBattleViewModel,
    navController: NavController,
    scrollState: ScrollState,
    onExit: () -> Unit,
) {
    val result = uiState.result
    if (result == null) {
        CenterLoading(stringResource(R.string.online_battle_loading_settling))
        return
    }
    // F1/P1-12：点评弹窗显隐（对齐 Flutter battle_entry.dart:306-321 对局结束自动弹：
    // 匹配对战 pvp_human 且已获取对方阵容（opponentTeamSpec 非空）时自动弹出，无需点击；
    // 自建房 pvp_room / 本地模拟不自动弹。手动「点评阵容」按钮保留为兜底入口。
    // remember(result)：同一 result 实例只自动弹一次，用户关闭后不再骚扰。
    var showReviewSheet by remember(result) {
        mutableStateOf(result.matchType == "pvp_human" && uiState.enemyTeam.isNotEmpty())
    }
    val resultIcon: ImageVector
    val color: Color
    when (result.myResult) {
        "win" -> { resultIcon = Icons.Filled.CheckCircle; color = Tokens.BattleState.Positive }
        "loss" -> { resultIcon = Icons.Filled.Close; color = Tokens.BattleState.Negative }
        else -> { resultIcon = Icons.Default.Groups; color = Color(0xFF9E9E9E) }
    }
    Column(
        horizontalAlignment = Alignment.CenterHorizontally,
        verticalArrangement = Arrangement.Center,
        modifier = Modifier
            .fillMaxSize()
            .verticalScroll(scrollState)
            .padding(Tokens.Spacing.Xl),
    ) {
        Icon(
            imageVector = resultIcon,
            contentDescription = null,
            modifier = Modifier.size(64.dp),
            tint = color,
        )
        Spacer(Modifier.height(Tokens.Spacing.Md))
        Text(
            text = result.resultLabel,
            fontSize = ResultLabelSize,
            fontWeight = FontWeight.Bold,
            color = color,
        )
        Spacer(Modifier.height(Tokens.Spacing.Sm))
        Text(
            text = "${uiState.myTeamName} VS ${result.enemyName}",
            fontSize = Tokens.Text.BodySecondarySize,
            color = LoyThemeColors.TextSecondary,
        )
        Spacer(Modifier.height(Tokens.Spacing.Xs))
        Text(
            text = stringResource(R.string.online_battle_result_summary, result.totalTurns, reasonLabel(result.reason)),
            fontSize = Tokens.Text.CaptionSize,
            color = LoyThemeColors.TextTertiary,
        )
        Spacer(Modifier.height(Tokens.Spacing.Section))
        // ── F1：查看战报（跳本地对局详情，对齐 Flutter battle_feature「查看战报」入口）──
        if (result.recordId.isNotBlank()) {
            OutlinedButton(
                onClick = { navController.navigate("battle_detail/${result.recordId}") },
                shape = RoundedCornerShape(Tokens.Radius.Pill),
                modifier = Modifier
                    .fillMaxWidth()
                    .height(44.dp),
            ) {
                Text(stringResource(R.string.online_battle_report_action), fontSize = Tokens.Text.BodySmallSize)
            }
            Spacer(Modifier.height(Tokens.Spacing.Sm))
        }
        // ── F1：点评阵容（对齐 Flutter 对局结束弹点评 sheet）──
        OutlinedButton(
            onClick = { showReviewSheet = true },
            shape = RoundedCornerShape(Tokens.Radius.Pill),
            modifier = Modifier
                .fillMaxWidth()
                .height(44.dp),
        ) {
            Text(stringResource(R.string.online_battle_review_action), fontSize = Tokens.Text.BodySmallSize)
        }
        Spacer(Modifier.height(Tokens.Spacing.Sm))
        Button(
            onClick = onExit,
            shape = RoundedCornerShape(Tokens.Radius.Pill),
            colors = ButtonDefaults.buttonColors(containerColor = LoyThemeColors.Primary),
            modifier = Modifier
                .fillMaxWidth()
                .height(48.dp),
        ) {
            Text(stringResource(R.string.online_battle_ended_return), fontSize = Tokens.Text.TitleSmallSize, fontWeight = FontWeight.SemiBold)
        }
    }
    // F1 点评弹窗（对齐 Flutter _PostBattleReviewSheet：点赞/评分/评论/提交/跳过）。
    if (showReviewSheet) {
        PostBattleReviewSheet(
            opponentName = result.enemyName,
            opponentPets = uiState.enemyTeam.map { it.name },
            onSubmit = { liked, rating, comment, onDone ->
                viewModel.submitMatchReview(liked, rating, comment, onDone)
            },
            onDismiss = { showReviewSheet = false },
        )
    }
}

/**
 * 对局后阵容点评底部弹窗（对齐 Flutter post_battle_review_sheet.dart）。
 *
 * 实际实现效果（2026-08-31 F1）：
 * - 点赞（toggle）/ 1-5 星评分 / 文字评论（可选，≤200 字），提交需至少一项内容；
 * - 评论标签「来自对战」由服务端自动设置（comment_tags），客户端只读；
 * - [onSubmit] 回调（liked, rating, comment, onDone(success, message)）：
 *   成功 → onDone(true, ...) 后弹窗自动关闭；失败 → 弹窗内展示错误信息（可重试）。
 */
@Composable
private fun PostBattleReviewSheet(
    opponentName: String,
    opponentPets: List<String>,
    onSubmit: (Boolean, Int?, String?, (Boolean, String) -> Unit) -> Unit,
    onDismiss: () -> Unit,
) {
    var isLiked by remember { mutableStateOf(false) }
    var rating by remember { mutableStateOf<Int?>(null) }
    var comment by remember { mutableStateOf("") }
    var submitting by remember { mutableStateOf(false) }
    var status by remember { mutableStateOf<Pair<Boolean, String>?>(null) }

    val canSubmit = isLiked || rating != null || comment.trim().isNotEmpty()

    fun submit() {
        if (!canSubmit || submitting) return
        submitting = true
        onSubmit(
            isLiked,
            rating,
            comment.trim().ifEmpty { null },
        ) { success, message ->
            submitting = false
            if (success) {
                onDismiss()
            } else {
                status = false to message
            }
        }
    }

    AlertDialog(
        onDismissRequest = { if (!submitting) onDismiss() },
        title = {
            Column {
                Row(verticalAlignment = Alignment.CenterVertically) {
                    Text(stringResource(R.string.online_battle_review_title), fontSize = Tokens.Text.TitleLargeSize, fontWeight = FontWeight.Bold)
                    Spacer(Modifier.width(Tokens.Spacing.Sm))
                    Box(
                        modifier = Modifier
                            .clip(RoundedCornerShape(Tokens.Radius.Sm))
                            .background(LoyThemeColors.Primary.copy(alpha = 0.1f))
                            .padding(horizontal = Tokens.Spacing.Sm, vertical = Tokens.Spacing.Chip),
                    ) {
                        Text(
                            text = stringResource(R.string.online_battle_review_from_battle),
                            fontSize = Tokens.Text.CaptionSecondarySize,
                            fontWeight = FontWeight.W500,
                            color = LoyThemeColors.Primary,
                        )
                    }
                }
            }
        },
        text = {
            Column(
                verticalArrangement = Arrangement.spacedBy(Tokens.Spacing.Sm),
                modifier = Modifier.verticalScroll(rememberScrollState()),
            ) {
                // 对方阵容展示（精灵名 chips，对齐 Flutter _buildOpponentTeam Wrap）。
                Text(
                    text = stringResource(R.string.online_battle_review_opponent_prefix) + if (opponentName.isNotBlank()) " · $opponentName" else "",
                    fontSize = Tokens.Text.CaptionSize,
                    color = LoyThemeColors.TextTertiary,
                )
                if (opponentPets.isEmpty()) {
                    Text("—", fontSize = Tokens.Text.CaptionSize, color = LoyThemeColors.TextTertiary)
                } else {
                    opponentPets.forEach { petName ->
                        Text(
                            text = petName,
                            fontSize = Tokens.Text.BodySecondarySize,
                            color = LoyThemeColors.TextPrimary,
                        )
                    }
                }
                Spacer(Modifier.height(Tokens.Spacing.Xs))
                // 点赞（toggle，对齐 Flutter _buildLikeSection）。
                Row(verticalAlignment = Alignment.CenterVertically) {
                    IconButton(
                        onClick = { if (!submitting) isLiked = !isLiked },
                        enabled = !submitting,
                    ) {
                        Icon(
                            imageVector = if (isLiked) Icons.Filled.Favorite else Icons.Filled.FavoriteBorder,
                            contentDescription = stringResource(R.string.online_battle_review_like),
                            tint = if (isLiked) LoyThemeColors.Error else LoyThemeColors.TextSecondary,
                        )
                    }
                    Text(
                        text = stringResource(R.string.online_battle_review_like),
                        fontSize = Tokens.Text.BodySmallSize,
                        color = LoyThemeColors.TextPrimary,
                    )
                }
                // 评分（1-5 星，对齐 Flutter _buildRatingSection）。
                Row(verticalAlignment = Alignment.CenterVertically) {
                    Text(
                        text = stringResource(R.string.online_battle_review_rating),
                        fontSize = Tokens.Text.BodySmallSize,
                        color = LoyThemeColors.TextPrimary,
                    )
                    Spacer(Modifier.width(Tokens.Spacing.Sm))
                    (1..5).forEach { starValue ->
                        val selected = rating != null && rating!! >= starValue
                        IconButton(
                            onClick = {
                                if (!submitting) {
                                    rating = if (rating == starValue) null else starValue
                                }
                            },
                            enabled = !submitting,
                            modifier = Modifier.size(32.dp),
                        ) {
                            Icon(
                                imageVector = if (selected) Icons.Filled.Star else Icons.Filled.StarBorder,
                                contentDescription = "$starValue 星",
                                tint = if (selected) Color(0xFFFFB300) else LoyThemeColors.TextTertiary,
                            )
                        }
                    }
                }
                // 文字评论（可选，≤200 字，对齐 Flutter _buildCommentSection）。
                OutlinedTextField(
                    value = comment,
                    onValueChange = { if (it.length <= 200) comment = it },
                    enabled = !submitting,
                    placeholder = { Text(stringResource(R.string.online_battle_review_comment_hint), fontSize = Tokens.Text.CaptionSize) },
                    label = { Text(stringResource(R.string.online_battle_review_comment), fontSize = Tokens.Text.CaptionSize) },
                    maxLines = 3,
                    modifier = Modifier.fillMaxWidth(),
                )
                // 提交状态反馈（失败保留弹窗可重试；成功自动关闭）。
                status?.let { (success, message) ->
                    Text(
                        text = message,
                        fontSize = Tokens.Text.CaptionSize,
                        color = if (success) LoyThemeColors.Success else LoyThemeColors.Error,
                    )
                }
            }
        },
        confirmButton = {
            TextButton(onClick = ::submit, enabled = canSubmit && !submitting) {
                Text(stringResource(R.string.online_battle_review_submit))
            }
        },
        dismissButton = {
            TextButton(onClick = onDismiss, enabled = !submitting) {
                Text(stringResource(R.string.online_battle_review_skip))
            }
        },
    )
}

@Composable
private fun reasonLabel(reason: String): String = when (reason) {
    "forfeit" -> stringResource(R.string.online_battle_reason_forfeit)
    "max_turns" -> stringResource(R.string.online_battle_reason_max_turns)
    "lives_depleted" -> stringResource(R.string.online_battle_reason_lives_depleted)
    "all_pets_fainted" -> stringResource(R.string.online_battle_reason_all_fainted)
    "opponent_timeout" -> stringResource(R.string.online_battle_reason_opponent_timeout)
    "match_cancelled" -> stringResource(R.string.online_battle_reason_cancelled)
    else -> reason
}

@Composable
private fun ErrorContent(
    message: String,
    onExit: () -> Unit,
) {
    Column(
        horizontalAlignment = Alignment.CenterHorizontally,
        verticalArrangement = Arrangement.Center,
        modifier = Modifier
            .fillMaxSize()
            .padding(Tokens.Spacing.Xl),
    ) {
        Icon(
            imageVector = Icons.Outlined.Warning,
            contentDescription = null,
            modifier = Modifier.size(48.dp),
            tint = Color(0xFFFFA000),
        )
        Spacer(Modifier.height(Tokens.Spacing.Md))
        Text(
            text = message,
            fontSize = Tokens.Text.BodySmallSize,
            color = LoyThemeColors.TextPrimary,
            textAlign = TextAlign.Center,
        )
        Spacer(Modifier.height(Tokens.Spacing.Section))
        Button(
            onClick = onExit,
            shape = RoundedCornerShape(Tokens.Radius.Pill),
            colors = ButtonDefaults.buttonColors(containerColor = LoyThemeColors.Primary),
        ) {
            Text(stringResource(R.string.online_battle_ended_return))
        }
    }
}

@Composable
private fun CenterLoading(text: String) {
    // 流程阶段过渡态（进入对局/AI 回退/阵容加载/战场加载/结算中）：非数据列表加载，
    // 不用结构化骨架占位（无对应内容形状）；spinner 收敛 24dp（对齐 LeaderboardScreen
    // 加载更多尺寸令牌），保留阶段文字语义（ADR-239 补充，2026-10-30）。
    Box(
        modifier = Modifier.fillMaxSize(),
        contentAlignment = Alignment.Center,
    ) {
        Column(horizontalAlignment = Alignment.CenterHorizontally) {
            CircularProgressIndicator(
                color = LoyThemeColors.Primary,
                modifier = Modifier.size(24.dp),
                strokeWidth = 2.5.dp,
            )
            Spacer(Modifier.height(Tokens.Spacing.Md))
            Text(text, fontSize = Tokens.Text.BodySecondarySize, color = LoyThemeColors.TextSecondary)
        }
    }
}


/** 在线快照精灵 → 信息栏中性数据（B4；ADR-053 AD-5）。 */
private fun OnlineBattleViewModel.OnlinePetUi.toStagePetUi() = StageSidePetUi(
    key = instanceId.toString(),
    name = name,
    types = types,
    hp = hp,
    maxHp = maxHp,
    energy = energy,
    fainted = fainted,
    statusEffects = statusEffects,
    statBuffs = statBuffs.map { StageStatBuffUi(it.label, it.stacks, it.kind) },
)

/** 在线精灵 → 对战 UI 适配（K-3 弹层复用 AI 弹层组件；敌方 skills 防泄露=空列表）。 */
private fun OnlineBattleViewModel.OnlinePetUi.toBattlePetUi(isEnemy: Boolean) = BattleViewModel.BattlePetUi(
    instanceId = instanceId,
    name = name,
    types = types,
    hp = hp,
    maxHp = maxHp,
    energy = energy,
    energyCap = energyCap,
    fainted = fainted,
    skills = if (isEnemy) emptyList() else skills.map {
        BattleViewModel.SkillUi(
            label = it.label, power = it.power, type = it.type,
            category = it.category, energyCost = it.energyCost,
        )
    },
    statusEffects = statusEffects.map { se -> BattleViewModel.StatusEffectUi(se.first, se.second) },
    statBuffs = statBuffs.map { BattleViewModel.StatBuffUi(label = it.label, stacks = it.stacks, kind = it.kind) },
    traitBuffLabels = traitBuffLabels,
)