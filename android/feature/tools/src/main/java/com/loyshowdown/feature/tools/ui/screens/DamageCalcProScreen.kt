package com.loyshowdown.feature.tools.ui.screens

import androidx.compose.animation.AnimatedVisibility
import androidx.compose.animation.core.tween
import androidx.compose.animation.expandVertically
import androidx.compose.animation.shrinkVertically
import android.graphics.Bitmap
import android.widget.Toast
import androidx.compose.foundation.Image
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.aspectRatio
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ExperimentalLayoutApi
import androidx.compose.foundation.layout.FlowRow
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.filled.ArrowBack
import androidx.compose.material.icons.filled.ExpandLess
import androidx.compose.material.icons.filled.ExpandMore
import androidx.compose.material.icons.filled.Share
import androidx.compose.material.icons.rounded.SwapHoriz
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Scaffold
import androidx.compose.material3.Switch
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.draw.drawWithContent
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.asImageBitmap
import androidx.compose.ui.graphics.layer.GraphicsLayer
import androidx.compose.ui.graphics.layer.drawLayer
import androidx.compose.ui.graphics.rememberGraphicsLayer
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.hilt.navigation.compose.hiltViewModel
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import androidx.navigation.NavController
import com.loyshowdown.core.data.model.PetForm
import com.loyshowdown.core.data.model.Skill
import com.google.zxing.BarcodeFormat
import com.google.zxing.EncodeHintType
import com.google.zxing.qrcode.QRCodeWriter
import com.loyshowdown.core.ui.components.PetSelectSheet
import com.loyshowdown.core.ui.components.SlotEditorPanel
import com.loyshowdown.core.ui.components.PetSpriteImage
import com.loyshowdown.core.ui.theme.LoyThemeColors
import com.loyshowdown.core.ui.theme.Tokens
import com.loyshowdown.core.ui.util.capturePngBytes
import com.loyshowdown.core.ui.util.savePngToGallery
import com.loyshowdown.core.ui.util.sharePngFile
import com.loyshowdown.feature.tools.viewmodel.DamageCalcViewModel
import com.loyshowdown.core.ui.util.capturePngBytes
import com.loyshowdown.core.ui.util.savePngToGallery
import com.loyshowdown.core.ui.util.sharePngFile
import com.loyshowdown.feature.tools.viewmodel.DamageCalcViewModel.DamageOutcome
import com.loyshowdown.core.ui.util.capturePngBytes
import com.loyshowdown.core.ui.util.savePngToGallery
import com.loyshowdown.core.ui.util.sharePngFile
import com.loyshowdown.feature.tools.viewmodel.DamageCalcViewModel.DirectPowerSpec
import com.loyshowdown.core.ui.util.capturePngBytes
import com.loyshowdown.core.ui.util.savePngToGallery
import com.loyshowdown.core.ui.util.sharePngFile
import com.loyshowdown.feature.tools.viewmodel.DamageCalcViewModel.FighterSlot
import com.loyshowdown.core.ui.util.capturePngBytes
import com.loyshowdown.core.ui.util.savePngToGallery
import com.loyshowdown.core.ui.util.sharePngFile
import com.loyshowdown.feature.tools.viewmodel.DamageCalcViewModel.StarfallOutcome
import com.loyshowdown.core.ui.util.capturePngBytes
import com.loyshowdown.core.ui.util.savePngToGallery
import com.loyshowdown.core.ui.util.sharePngFile
import com.loyshowdown.feature.tools.viewmodel.DamageCalcViewModel.StatusModifiers
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import kotlin.math.max

/**
 * 伤害计算器 · 专业版（重构稿）。
 *
 * 结构（对齐设计稿 v3）：
 *  我方卡 → 换边 → 敌方卡 → 技能参数（可直接威力）→ 增减益（可自动折叠）→ 底部结果条
 * 结果页为纯呈现（无操作按钮），6 步拆解 + 伤害构成。
 *
 * 合规：✅ 符合 L1-001~019 / L2-005~018（Android · Compose）
 * [TODO i18n] 新屏文案暂用中文字面量，待与 strings.xml 统一。
 */
@Composable
fun DamageCalcProScreen(navController: NavController) {
    val vm: DamageCalcViewModel = hiltViewModel()
    val state by vm.uiState.collectAsStateWithLifecycle()
    var showResult by remember { mutableStateOf(false) }
    var autoCollapse by remember { mutableStateOf(true) }
    var pickerSide by remember { mutableStateOf<Int?>(null) }
    var configSide by remember { mutableStateOf<Int?>(null) }
    var showPoster by remember { mutableStateOf(false) }
    var buffSide by remember { mutableIntStateOf(0) }

    LaunchedEffect(Unit) { vm.initialize() }
    // 行内配置面板需要技能池；面板关闭即释放（toggleSkill 依赖 skillPanelSide）
    LaunchedEffect(configSide) {
        if (configSide == null) vm.closeSkillPool() else vm.openSkillPool(configSide!!)
    }

    val mySlot = state.mySlots.getOrNull(state.selectedMyIndex)
    val enemySlot = state.enemySlots.getOrNull(state.selectedEnemyIndex)
    val myOutcome = state.myResults.firstOrNull { it != null }
    val hits = state.directPower.hits.coerceAtLeast(1)
    val starfall = state.enemyStarfall
    val starfallCounted = state.starfallIncluded && state.enemyStatus.starfallStacks > 0
    val skillTotal = (myOutcome?.damage ?: 0) * hits
    val total = skillTotal + if (starfallCounted) (starfall?.damage ?: 0) else 0
    val enemyHp = state.enemyStatsPreview.getOrNull(0)?.second ?: 0
    val hpPercent = if (enemyHp > 0) total * 100.0 / enemyHp else 0.0

    Scaffold(
        containerColor = LoyThemeColors.Background,
        topBar = {
            Row(
                modifier = Modifier
                    .fillMaxWidth()
                    .padding(horizontal = Tokens.Spacing.Sm, vertical = Tokens.Spacing.Xs),
                verticalAlignment = Alignment.CenterVertically,
            ) {
                IconButton(onClick = { navController.popBackStack() }) {
                    Icon(Icons.AutoMirrored.Filled.ArrowBack, contentDescription = "返回")
                }
                Text("伤害计算器", style = MaterialTheme.typography.titleLarge, fontWeight = FontWeight.Bold)
                Spacer(Modifier.weight(1f))
                Text(
                    text = "专业",
                    style = MaterialTheme.typography.labelLarge,
                    color = LoyThemeColors.Primary,
                    modifier = Modifier
                        .clip(RoundedCornerShape(Tokens.Radius.Pill))
                        .background(LoyThemeColors.PrimarySoft)
                        .padding(horizontal = 10.dp, vertical = 4.dp),
                )
            }
        },
    ) { padding ->
        Box(
            modifier = Modifier
                .fillMaxSize()
                .padding(padding),
        ) {
        Column(
            modifier = Modifier
                .fillMaxSize()
                .verticalScroll(rememberScrollState())
                .padding(horizontal = Tokens.Spacing.Lg)
                .padding(bottom = 96.dp),
            verticalArrangement = Arrangement.spacedBy(Tokens.Spacing.Sm),
        ) {
            Text(
                text = "对局",
                style = MaterialTheme.typography.labelLarge,
                color = LoyThemeColors.TextSecondary,
            )

            ProFighterCard(
                sideLabel = "我方 · 进攻",
                slot = mySlot,
                stats = state.myStatsPreview,
                onEdit = { pickerSide = 0 },
                onOpenConfig = { configSide = if (configSide == 0) null else 0 },
            )

            val myPetForConfig = mySlot?.pet
            if (configSide == 0 && myPetForConfig != null) {
                SlotEditorPanel(
                    pet = myPetForConfig,
                    skillPool = state.skillPool,
                    selectedSkillIds = mySlot?.skills?.map { it.id } ?: emptyList(),
                    nature = mySlot?.nature,
                    bloodline = mySlot?.bloodline,
                    ivs = ivMap(mySlot?.ivs ?: emptyList()),
                    onSkillToggle = vm::toggleSkill,
                    onSkillReorder = { from, to -> vm.reorderSlotSkill(0, from, to) },
                    onRemoveSlotSkill = { id -> vm.removeSlotSkill(0, id) },
                    onNatureChange = { n -> if (n != null) vm.setAttackerNature(n) },
                    onBloodlineChange = { vm.setSlotBloodline(0, it) },
                    onIvChange = { key, value -> vm.setAttackerIv(ivIndex(key), value) },
                    onChangePet = { pickerSide = 0 },
                    onRemovePet = {},
                    forms = vm.alternateForms(myPetForConfig),
                    onSwitchForm = { uid -> vm.changeSlotForm(0, uid) },
                    fetchSkillEffects = vm::skillEffectsForSkill,
                    skillGroupMode = state.skillGroupMode,
                )
            }

            SwapBar(onSwap = { vm.swapSides() })

            ProFighterCard(
                sideLabel = "敌方 · 防守",
                slot = enemySlot,
                stats = state.enemyStatsPreview,
                onEdit = { pickerSide = 1 },
                onOpenConfig = { configSide = if (configSide == 1) null else 1 },
            )

            val enemyPetForConfig = enemySlot?.pet
            if (configSide == 1 && enemyPetForConfig != null) {
                SlotEditorPanel(
                    pet = enemyPetForConfig,
                    skillPool = state.skillPool,
                    selectedSkillIds = enemySlot?.skills?.map { it.id } ?: emptyList(),
                    nature = enemySlot?.nature,
                    bloodline = enemySlot?.bloodline,
                    ivs = ivMap(enemySlot?.ivs ?: emptyList()),
                    onSkillToggle = vm::toggleSkill,
                    onSkillReorder = { from, to -> vm.reorderSlotSkill(1, from, to) },
                    onRemoveSlotSkill = { id -> vm.removeSlotSkill(1, id) },
                    onNatureChange = { n -> if (n != null) vm.setDefenderNature(n) },
                    onBloodlineChange = { vm.setSlotBloodline(1, it) },
                    onIvChange = { key, value -> vm.setDefenderIv(ivIndex(key), value) },
                    onChangePet = { pickerSide = 1 },
                    onRemovePet = {},
                    forms = vm.alternateForms(enemyPetForConfig),
                    onSwitchForm = { uid -> vm.changeSlotForm(1, uid) },
                    fetchSkillEffects = vm::skillEffectsForSkill,
                    skillGroupMode = state.skillGroupMode,
                )
            }

            SkillParamCard(
                spec = state.directPower,
                onChange = { vm.setDirectPower(it) },
            )

            FoldableBuffCard(
                side = buffSide,
                onSideChange = { buffSide = it },
                status = if (buffSide == 0) state.myStatus else state.enemyStatus,
                onStatusChange = { field, value ->
                    if (buffSide == 0) vm.setMyStatus(field, value) else vm.setEnemyStatus(field, value)
                },
                onTypeOverride = { vm.setTypeOverride(buffSide, it) },
                starfallStacks = state.enemyStatus.starfallStacks,
                onStarfallChange = { vm.setEnemyStarfallStacks(it) },
                starfallIncluded = state.starfallIncluded,
                onStarfallIncluded = { vm.setStarfallIncluded(it) },
                // 引爆触发来源属于**攻击方**（此处显示的星陨 = 我方攻击引爆敌方）
                starfallTrigger = state.myStatus.starfallTrigger,
                onStarfallTriggerChange = { vm.setStarfallTrigger(0, it) },
                // 特性威力通道（B50 · ADR-315）：亮/灰与状态文案取该侧当前展示技能的引擎判定
                traitInfo = traitRowStateOf(
                    outcome = if (buffSide == 0) state.myResults.firstOrNull { it != null } else state.enemyResults.firstOrNull { it != null },
                    status = if (buffSide == 0) state.myStatus else state.enemyStatus,
                ),
                onToggleLastTurnType = { vm.toggleLastTurnType(buffSide, it) },
                autoCollapse = autoCollapse,
                onAutoCollapseChange = { autoCollapse = it },
            )
        }

        // 常驻结果条（不随内容滚动，不遮挡内容：内容底部预留 96dp）
        ResultBar(
            total = total,
            perHit = myOutcome?.damage ?: 0,
            hits = hits,
            hpPercent = hpPercent,
            starfall = if (starfallCounted) (starfall?.damage ?: 0) else 0,
            onOpen = { showResult = true },
            modifier = Modifier.align(Alignment.BottomCenter),
        )
        }
    }

    if (showResult) {
        DamageResultOverlay(
            myPet = mySlot?.pet,
            enemyPet = enemySlot?.pet,
            myNature = mySlot?.nature.orEmpty(),
            enemyNature = enemySlot?.nature.orEmpty(),
            myIvs = mySlot?.ivs ?: emptyList(),
            enemyIvs = enemySlot?.ivs ?: emptyList(),
            outcome = myOutcome,
            hits = hits,
            starfall = if (starfallCounted) starfall else null,
            traitState = traitRowStateOf(myOutcome, state.myStatus),
            total = total,
            enemyHp = enemyHp,
            hpPercent = hpPercent,
            onClose = { showResult = false },
            onShare = { showPoster = true },
        )
    }

    if (showPoster) {
        DamageSharePoster(
            total = total,
            perHit = myOutcome?.damage ?: 0,
            hits = hits,
            hpPercent = hpPercent,
            myPet = mySlot?.pet,
            enemyPet = enemySlot?.pet,
            myNature = mySlot?.nature.orEmpty(),
            enemyNature = enemySlot?.nature.orEmpty(),
            steps = buildSteps(myOutcome, if (starfallCounted) starfall else null, traitRowStateOf(myOutcome, state.myStatus)),
            onClose = { showPoster = false },
        )
    }

    // 精灵选择（复用公共 PetSelectSheet；性格 / 个体 / 技能的细调走配置面板 [TODO 复用 SlotEditorPanel]）
    val side = pickerSide
    if (side != null) {
        PetSelectSheet(
            pets = state.pets,
            onDismiss = { pickerSide = null },
            onSelect = { uid ->
                if (side == 0) {
                    vm.selectMySlot(state.selectedMyIndex, uid)
                } else {
                    vm.selectEnemySlot(state.selectedEnemyIndex, uid)
                }
                pickerSide = null
            },
        )
    }
}

// ────────────────────────────── 六维单元格 ──────────────────────────────

/**
 * 六维单元格：右上角性格增减（↑ / ↓），右下角个体值。
 *
 * 设计意图：性格与个体的影响不再单列一行说明，直接落在数值上，扫一眼就能看出「哪项加了、加多少」。
 */
@Composable
private fun StatCell(
    value: Int,
    label: String,
    natureSymbol: String?,
    iv: Int,
    highlight: Boolean,
    modifier: Modifier = Modifier,
) {
    Box(
        modifier = modifier
            .height(46.dp)
            .clip(RoundedCornerShape(Tokens.Radius.Md))
            .background(if (highlight) LoyThemeColors.PrimarySoft else MaterialTheme.colorScheme.surfaceVariant.copy(alpha = 0.35f)),
    ) {
        Text(
            text = value.toString(),
            style = MaterialTheme.typography.labelLarge.copy(fontSize = 13.sp, fontWeight = FontWeight.SemiBold),
            color = if (highlight) LoyThemeColors.Primary else LoyThemeColors.TextPrimary,
            modifier = Modifier.align(Alignment.Center),
        )
        Text(
            text = label,
            style = MaterialTheme.typography.labelSmall.copy(fontSize = 9.sp),
            color = LoyThemeColors.TextTertiary,
            modifier = Modifier
                .align(Alignment.BottomStart)
                .padding(start = 4.dp, bottom = 3.dp),
        )
        if (natureSymbol != null) {
            Text(
                text = natureSymbol,
                style = MaterialTheme.typography.labelSmall.copy(fontSize = 9.sp, fontWeight = FontWeight.Bold),
                color = if (natureSymbol == "↑") LoyThemeColors.Success else LoyThemeColors.Error,
                modifier = Modifier
                    .align(Alignment.TopEnd)
                    .padding(end = 4.dp, top = 2.dp),
            )
        }
        if (iv > 0) {
            Text(
                text = iv.toString(),
                style = MaterialTheme.typography.labelSmall.copy(fontSize = 8.sp),
                color = LoyThemeColors.TextFourth,
                modifier = Modifier
                    .align(Alignment.BottomEnd)
                    .padding(end = 4.dp, bottom = 3.dp),
            )
        }
    }
}

/** 性格名（「固执 物攻+ 魔攻-」）→ 各维增减符号。 */
private fun natureSymbols(nature: String): Map<String, String> {
    if (nature.isBlank()) return emptyMap()
    return nature.split(" ")
        .mapNotNull { token ->
            when {
                token.endsWith("+") -> token.dropLast(1) to "↑"
                token.endsWith("-") -> token.dropLast(1) to "↓"
                else -> null
            }
        }
        .toMap()
}

/** 性格短名：取「固执 物攻+ 魔攻-」首段。 */
private fun natureName(nature: String): String = nature.substringBefore(" ").ifBlank { "无" }

// ────────────────────────────── 精灵卡 ──────────────────────────────

@Composable
private fun ProFighterCard(
    sideLabel: String,
    slot: FighterSlot?,
    stats: List<Pair<String, Int>>,
    onEdit: () -> Unit,
    onOpenConfig: () -> Unit,
) {
    val pet = slot?.pet
    val symbols = remember(slot?.nature) { natureSymbols(slot?.nature.orEmpty()) }
    val highlightIndex = if (sideLabel.contains("进攻")) 1 else 3

    Column(
        modifier = Modifier
            .fillMaxWidth()
            .clip(RoundedCornerShape(Tokens.Radius.Xl))
            .background(LoyThemeColors.Surface)
            .clickable(onClick = onOpenConfig)
            .padding(Tokens.Spacing.Md),
        verticalArrangement = Arrangement.spacedBy(Tokens.Spacing.Sm),
    ) {
        Row(verticalAlignment = Alignment.CenterVertically) {
            Text(sideLabel, style = MaterialTheme.typography.labelSmall, color = LoyThemeColors.TextSecondary)
            Spacer(Modifier.weight(1f))
            Text(
                text = if (pet == null) "选择精灵" else "更换",
                style = MaterialTheme.typography.labelSmall,
                color = LoyThemeColors.Primary,
                modifier = Modifier.clickable(onClick = onEdit),
            )
        }

        Row(verticalAlignment = Alignment.CenterVertically) {
            Box(
                modifier = Modifier
                    .size(52.dp)
                    .clip(RoundedCornerShape(Tokens.Radius.Lg))
                    .background(LoyThemeColors.PrimarySoft),
                contentAlignment = Alignment.Center,
            ) {
                if (pet != null) {
                    PetSpriteImage(pinyin = pet.spritePinyin, petName = pet.petName, size = 46.dp)
                } else {
                    Text("+", style = MaterialTheme.typography.titleMedium, color = LoyThemeColors.TextTertiary)
                }
            }
            Spacer(Modifier.width(Tokens.Spacing.Md))
            Column(verticalArrangement = Arrangement.spacedBy(4.dp)) {
                Text(
                    text = pet?.petName ?: "未选择精灵",
                    style = MaterialTheme.typography.titleMedium,
                    fontWeight = FontWeight.Bold,
                    color = LoyThemeColors.TextPrimary,
                )
                Row(horizontalArrangement = Arrangement.spacedBy(4.dp)) {
                    TagChip("Lv.60")
                    TagChip("★5", accent = true)
                    if (slot != null) TagChip(natureName(slot.nature))
                    TagChip("加点 50")
                }
            }
        }

        if (stats.isNotEmpty()) {
            Row(horizontalArrangement = Arrangement.spacedBy(4.dp)) {
                stats.forEachIndexed { index, (label, value) ->
                    StatCell(
                        value = value,
                        label = label,
                        natureSymbol = symbols[label],
                        iv = slot?.ivs?.getOrNull(index) ?: 0,
                        highlight = index == highlightIndex,
                        modifier = Modifier.weight(1f),
                    )
                }
            }
        }

        Row(horizontalArrangement = Arrangement.spacedBy(4.dp)) {
            val skills = slot?.skills.orEmpty()
            repeat(4) { index ->
                val skill = skills.getOrNull(index)
                SkillChip(
                    name = skill?.name ?: if (index == 0) "＋自定义" else "＋",
                    filled = skill != null,
                    modifier = Modifier.weight(1f),
                )
            }
        }
    }
}

@Composable
private fun TagChip(text: String, accent: Boolean = false) {
    Text(
        text = text,
        style = MaterialTheme.typography.labelSmall.copy(fontSize = 9.sp),
        color = if (accent) LoyThemeColors.Accent else LoyThemeColors.TextSecondary,
        modifier = Modifier
            .clip(RoundedCornerShape(Tokens.Radius.Chip))
            .background(if (accent) LoyThemeColors.WarningBg else MaterialTheme.colorScheme.surfaceVariant.copy(alpha = 0.6f))
            .padding(horizontal = 6.dp, vertical = 2.dp),
    )
}

@Composable
private fun SkillChip(name: String, filled: Boolean, modifier: Modifier = Modifier) {
    Text(
        text = name,
        style = MaterialTheme.typography.labelSmall.copy(fontSize = 10.sp),
        color = if (filled) LoyThemeColors.TextSecondary else LoyThemeColors.Primary,
        maxLines = 1,
        overflow = TextOverflow.Ellipsis,
        textAlign = TextAlign.Center,
        modifier = modifier
            .height(30.dp)
            .clip(RoundedCornerShape(Tokens.Radius.Chip))
            .background(if (filled) MaterialTheme.colorScheme.surfaceVariant.copy(alpha = 0.6f) else LoyThemeColors.PrimarySoft)
            .padding(horizontal = 4.dp, vertical = 8.dp),
    )
}

// ────────────────────────────── 换边 ──────────────────────────────

/** VS 换边：点击交换进攻/防守（含六维、性格、技能、增减益）。 */
@Composable
private fun SwapBar(onSwap: () -> Unit) {
    Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(8.dp)) {
        Box(Modifier.weight(1f).height(1.dp).background(LoyThemeColors.Divider.copy(alpha = 0.3f)))
        Row(
            modifier = Modifier
                .clip(RoundedCornerShape(Tokens.Radius.Pill))
                .background(LoyThemeColors.PrimarySoft)
                .clickable(onClick = onSwap)
                .padding(horizontal = 10.dp, vertical = 5.dp),
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.spacedBy(4.dp),
        ) {
            Icon(Icons.Rounded.SwapHoriz, contentDescription = null, tint = LoyThemeColors.Primary, modifier = Modifier.size(14.dp))
            Text("切换攻防", style = MaterialTheme.typography.labelSmall, color = LoyThemeColors.Primary)
        }
        Box(Modifier.weight(1f).height(1.dp).background(LoyThemeColors.Divider.copy(alpha = 0.3f)))
    }
}

// ────────────────────────────── 技能参数 ──────────────────────────────

@Composable
private fun SkillParamCard(spec: DirectPowerSpec, onChange: (DirectPowerSpec) -> Unit) {
    Column(
        modifier = Modifier
            .fillMaxWidth()
            .clip(RoundedCornerShape(Tokens.Radius.Xl))
            .background(LoyThemeColors.Surface)
            .padding(Tokens.Spacing.Md),
        verticalArrangement = Arrangement.spacedBy(Tokens.Spacing.Sm),
    ) {
        Row(verticalAlignment = Alignment.CenterVertically) {
            Text("技能参数", style = MaterialTheme.typography.labelSmall, color = LoyThemeColors.TextSecondary)
            Spacer(Modifier.width(6.dp))
            TagChip(if (spec.enabled) "直接威力" else "已选技能", accent = spec.enabled)
            Spacer(Modifier.weight(1f))
            Text("编辑", style = MaterialTheme.typography.labelSmall, color = LoyThemeColors.Primary)
        }

        Row(verticalAlignment = Alignment.CenterVertically) {
            Text(
                text = if (spec.enabled) "直接威力" else "烈焰连斩",
                style = MaterialTheme.typography.titleSmall,
                fontWeight = FontWeight.Bold,
                color = LoyThemeColors.TextPrimary,
            )
            Spacer(Modifier.width(6.dp))
            Text(
                text = "${typeLabel(spec.type)} · ${if (spec.category == "physical") "物理" else "魔法"}",
                style = MaterialTheme.typography.labelSmall,
                color = LoyThemeColors.TextTertiary,
            )
            Spacer(Modifier.weight(1f))
            Text(
                text = "${spec.power} × ${spec.hits}",
                style = MaterialTheme.typography.labelLarge,
                fontWeight = FontWeight.SemiBold,
                color = LoyThemeColors.TextPrimary,
            )
        }

        Row(verticalAlignment = Alignment.CenterVertically) {
            Text(
                text = "跳过技能选择，按威力 / 连击直接计算",
                style = MaterialTheme.typography.labelSmall,
                color = LoyThemeColors.TextTertiary,
                modifier = Modifier.weight(1f),
            )
            Switch(
                checked = spec.enabled,
                onCheckedChange = { onChange(spec.copy(enabled = it)) },
                modifier = Modifier.height(24.dp),
            )
        }

        if (spec.enabled) {
            Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                Stepper(
                    label = "威力",
                    value = spec.power.toString(),
                    onMinus = { onChange(spec.copy(power = (spec.power - 10).coerceAtLeast(10))) },
                    onPlus = { onChange(spec.copy(power = (spec.power + 10).coerceAtMost(400))) },
                    modifier = Modifier.weight(1f),
                )
                Stepper(
                    label = "连击",
                    value = spec.hits.toString(),
                    onMinus = { onChange(spec.copy(hits = max(1, spec.hits - 1))) },
                    onPlus = { onChange(spec.copy(hits = (spec.hits + 1).coerceAtMost(10))) },
                    modifier = Modifier.weight(1f),
                )
            }
        }
    }
}

private fun typeLabel(type: String): String = when (type.lowercase()) {
    "fire" -> "火"
    "water" -> "水"
    "grass" -> "草"
    "light" -> "光"
    "dark" -> "暗"
    "electric" -> "电"
    "ice" -> "冰"
    "ground" -> "地"
    "flying" -> "翼"
    "poison" -> "毒"
    "dragon" -> "龙"
    "machine" -> "机械"
    "fighting" -> "武"
    "bug" -> "虫"
    "ghost" -> "幽"
    "cute" -> "萌"
    "phantom" -> "幻"
    else -> "普通"
}

@Composable
private fun Stepper(
    label: String,
    value: String,
    onMinus: () -> Unit,
    onPlus: () -> Unit,
    modifier: Modifier = Modifier,
) {
    Row(
        modifier = modifier
            .height(34.dp)
            .clip(RoundedCornerShape(Tokens.Radius.Md))
            .background(MaterialTheme.colorScheme.surfaceVariant.copy(alpha = 0.5f))
            .padding(horizontal = 6.dp),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        Text(label, style = MaterialTheme.typography.labelSmall, color = LoyThemeColors.TextSecondary)
        Spacer(Modifier.weight(1f))
        StepButton("−", onMinus)
        Text(
            text = value,
            style = MaterialTheme.typography.labelLarge,
            fontWeight = FontWeight.SemiBold,
            textAlign = TextAlign.Center,
            modifier = Modifier.width(38.dp),
        )
        StepButton("+", onPlus)
    }
}

@Composable
private fun StepButton(text: String, onClick: () -> Unit) {
    Box(
        modifier = Modifier
            .size(22.dp)
            .clip(RoundedCornerShape(Tokens.Radius.Sm))
            .background(LoyThemeColors.Surface)
            .clickable(onClick = onClick),
        contentAlignment = Alignment.Center,
    ) {
        Text(text, style = MaterialTheme.typography.labelLarge, color = LoyThemeColors.TextSecondary)
    }
}

// ────────────────────────────── 增减益（可折叠） ──────────────────────────────

/**
 * 特性威力行状态（B50 · ADR-315 §四）：一个行同时承载「生效与否」语义。
 *
 * - **亮**（[TraitActive] 色）= 引擎判定生效，或用户已手动填写；
 * - **灰** = 未生效 / 待补条件（`determinate=false`，禁止说成「不生效」，L1-019）/
 *   引擎未收录 / 该形态无特性。
 */
private data class TraitRowState(
    /** 攻击方特性名（null = 无特性或暂无计算结果）。 */
    val traitName: String?,
    /** 该侧手填特性威力%（非 0 = 手动覆盖，恒生效且不与自动值叠加）。 */
    val manualPercent: Int,
    /** 引擎是否收录该特性。 */
    val known: Boolean,
    /** 引擎判定上下文是否充分。 */
    val determinate: Boolean,
    /** 引擎上报缺失的上下文字段（camelCase）。 */
    val missing: List<String>,
    /** 特性威力实际计入（百分比；手动优先）。 */
    val appliedPercent: Double,
    /** 该侧已选「上回合系别」（补条件用）。 */
    val lastTurnTypes: List<String>,
) {
    /** 是否有可判定的引擎结果（区分「无特性 / 无结果」与「判定不生效」两种灰）。 */
    val hasEngineResult: Boolean get() = traitName != null
}

/** 由该侧首个计算结果 + 状态合成特性行状态（无结果时仅手填通道可用）。 */
private fun traitRowStateOf(outcome: DamageOutcome?, status: StatusModifiers): TraitRowState =
    TraitRowState(
        traitName = outcome?.traitName,
        manualPercent = status.traitPowerPercent,
        known = outcome?.traitKnown ?: false,
        determinate = outcome?.traitDeterminate ?: false,
        missing = outcome?.traitMissing ?: emptyList(),
        appliedPercent = outcome?.traitAppliedPercent ?: 0.0,
        lastTurnTypes = status.lastTurnUsedSkillTypes,
    )

/**
 * 特性行状态文案（镜像 Web `TraitPowerChip` 的六态区分，zh-CN 同文案；
 * 两种灰不同文案：未知 ≠ 不生效，L1-019）。
 */
private fun traitStatusText(state: TraitRowState): String {
    val manual = state.manualPercent != 0
    val autoActive = state.hasEngineResult && state.determinate && state.appliedPercent != 0.0
    return when {
        manual -> "已手动填写 +${state.manualPercent}%"
        !state.hasEngineResult -> "该侧暂无特性判定（无特性 / 未计算）"
        !state.known -> "引擎未收录该特性"
        !state.determinate -> if (state.missing.contains("lastTurnUsedSkillTypes")) {
            "待补充：上回合用过哪些系别"
        } else {
            "依赖对局内状态，请手动填写"
        }
        autoActive -> "引擎判定生效 +${"%.1f".format(state.appliedPercent)}%"
        else -> "本次不生效"
    }
}

/** 特性行是否点亮（亮 = 手动已填或引擎判定生效并计入非 0）。 */
private fun traitRowActive(state: TraitRowState): Boolean =
    state.manualPercent != 0 || (state.hasEngineResult && state.determinate && state.appliedPercent != 0.0)

@Composable
private fun FoldableBuffCard(
    side: Int,
    onSideChange: (Int) -> Unit,
    status: StatusModifiers,
    onStatusChange: (String, Int) -> Unit,
    onTypeOverride: (String) -> Unit,
    starfallStacks: Int,
    onStarfallChange: (Int) -> Unit,
    starfallIncluded: Boolean,
    onStarfallIncluded: (Boolean) -> Unit,
    /** 引爆触发来源（攻击方 = 我方的状态；CORR-BATTLE-073）。 */
    starfallTrigger: String,
    onStarfallTriggerChange: (String) -> Unit,
    /** 特性威力行状态（B50：亮/灰 + 补条件引导）。 */
    traitInfo: TraitRowState?,
    /** 切换「上回合系别」补条件（作用于当前编辑侧）。 */
    onToggleLastTurnType: (String) -> Unit,
    autoCollapse: Boolean,
    onAutoCollapseChange: (Boolean) -> Unit,
) {
    // 停止操作 2s 自动折叠（折叠时长走令牌 Tokens.Anim.DurationCollapseMs）
    var expanded by remember { mutableStateOf(true) }
    var tick by remember { mutableIntStateOf(0) }

    LaunchedEffect(tick, expanded, autoCollapse) {
        if (autoCollapse && expanded && tick > 0) {
            delay(2000)
            expanded = false
        }
    }

    fun bump() {
        tick += 1
    }

    val chips = buildList {
        if (status.fixedPowerDelta != 0) add("固定威力 ${signed(status.fixedPowerDelta, "")}")
        if (status.skillPowerPercent != 0) add("技能威力 ${signed(status.skillPowerPercent)}")
        if (status.traitPowerPercent != 0) add("特性威力 ${signed(status.traitPowerPercent)}")
        if (status.physicalAttackChangePercent != 0) add("物攻 ${signed(status.physicalAttackChangePercent)}")
        if (status.magicalAttackChangePercent != 0) add("魔攻 ${signed(status.magicalAttackChangePercent)}")
        if (status.physicalDefenseChangePercent != 0) add("物防 ${signed(status.physicalDefenseChangePercent)}")
        if (status.magicalDefenseChangePercent != 0) add("魔防 ${signed(status.magicalDefenseChangePercent)}")
        if (status.speedChange != 0) add("速度 ${signed(status.speedChange)}")
        if (status.typeOverride != "auto") add("克制 " + typeOverrideLabel(status.typeOverride))
        if (status.damageBonusPercent != 0) add("增伤 ${signed(status.damageBonusPercent)}")
        if (status.damageReducePercent != 0) add("减伤 ${signed(status.damageReducePercent)}")
        if (starfallStacks > 0 && starfallIncluded) add("星陨 $starfallStacks 层")
    }

    Column(
        modifier = Modifier
            .fillMaxWidth()
            .clip(RoundedCornerShape(Tokens.Radius.Xl))
            .background(LoyThemeColors.Surface)
            .padding(Tokens.Spacing.Md),
        verticalArrangement = Arrangement.spacedBy(Tokens.Spacing.Sm),
    ) {
        Row(verticalAlignment = Alignment.CenterVertically) {
            Text("增益 / 减益", style = MaterialTheme.typography.labelSmall, color = LoyThemeColors.TextSecondary)
            Spacer(Modifier.width(6.dp))
            Text(
                text = "已设 ${chips.size} 项",
                style = MaterialTheme.typography.labelSmall,
                color = LoyThemeColors.TextTertiary,
            )
            Spacer(Modifier.weight(1f))
            Text("自动折叠", style = MaterialTheme.typography.labelSmall, color = LoyThemeColors.TextTertiary)
            Switch(
                checked = autoCollapse,
                onCheckedChange = onAutoCollapseChange,
                modifier = Modifier.height(22.dp),
            )
        }

        // 编辑对象：攻击方（威力/攻/增伤）/ 防守方（防/减伤）
        Row(horizontalArrangement = Arrangement.spacedBy(4.dp)) {
            SideChip("我方 · 攻击方", side == 0) { onSideChange(0) }
            SideChip("敌方 · 防守方", side == 1) { onSideChange(1) }
        }

        AnimatedVisibility(
            visible = expanded,
            enter = expandVertically(tween(Tokens.Anim.DurationCollapseMs)),
            exit = shrinkVertically(tween(Tokens.Anim.DurationCollapseMs)),
        ) {
            Column(verticalArrangement = Arrangement.spacedBy(Tokens.Spacing.Xs)) {
                GroupLabel("威力区", "固定值 + 技能/特性两个独立百分比通道（特性可引擎自动判定）")
                BuffRow("固定威力", status.fixedPowerDelta, step = 10, unit = "") { bump(); onStatusChange("fixedPower", it) }
                BuffRow("技能威力", status.skillPowerPercent, step = 10) { bump(); onStatusChange("skillPower", it) }
                // 特性威力行（B50 · ADR-315 §四）：亮 = 手填非 0 或引擎判定生效；灰 ≠ 不生效，
                // 状态文案区分「待补条件 / 依赖对局状态 / 未收录 / 不生效」（L1-019 两种灰）。
                val traitState = traitInfo
                BuffRow(
                    "特性威力",
                    status.traitPowerPercent,
                    step = 10,
                    accent = traitState != null && traitRowActive(traitState),
                ) { bump(); onStatusChange("traitPower", it) }
                if (traitState != null && traitState.traitName != null) {
                    Text(
                        text = "${traitState.traitName} · ${traitStatusText(traitState)}",
                        style = MaterialTheme.typography.labelSmall.copy(fontSize = 9.sp),
                        color = if (traitRowActive(traitState)) LoyThemeColors.TraitActive else LoyThemeColors.TextTertiary,
                        modifier = Modifier.padding(start = 2.dp, bottom = 2.dp),
                    )
                }
                // 补条件（ADR-315 §四「上下文不足 → 填了变亮」）：仅引擎上报缺上回合系别时出现
                if (traitState != null && traitState.missing.contains("lastTurnUsedSkillTypes")) {
                    LastTurnTypeChips(
                        selected = traitState.lastTurnTypes,
                        onToggle = { bump(); onToggleLastTurnType(it) },
                    )
                }

                GroupLabel("攻防等级", "按百分比修正攻/防六维")
                BuffRow("物攻", status.physicalAttackChangePercent, step = 10) { bump(); onStatusChange("physicalAttack", it) }
                BuffRow("魔攻", status.magicalAttackChangePercent, step = 10) { bump(); onStatusChange("magicalAttack", it) }
                BuffRow("物防", status.physicalDefenseChangePercent, step = 10) { bump(); onStatusChange("physicalDefense", it) }
                BuffRow("魔防", status.magicalDefenseChangePercent, step = 10) { bump(); onStatusChange("magicalDefense", it) }
                BuffRow("速度", status.speedChange, step = 10) { bump(); onStatusChange("speed", it) }

                GroupLabel("克制关系", "默认按系别查表，可手动覆盖")
                Row(horizontalArrangement = Arrangement.spacedBy(4.dp)) {
                    TypeChip("自动", status.typeOverride == "auto", Modifier.weight(1f)) { bump(); onTypeOverride("auto") }
                    TypeChip("抵抗 ×0.5", status.typeOverride == "resist", Modifier.weight(1f)) { bump(); onTypeOverride("resist") }
                    TypeChip("普通 ×1", status.typeOverride == "normal", Modifier.weight(1f)) { bump(); onTypeOverride("normal") }
                    TypeChip("克制 ×2", status.typeOverride == "weak", Modifier.weight(1f)) { bump(); onTypeOverride("weak") }
                    TypeChip("双克 ×4", status.typeOverride == "double", Modifier.weight(1f)) { bump(); onTypeOverride("double") }
                }

                GroupLabel("最终乘区", "增伤与减伤独立乘算")
                BuffRow("增伤", status.damageBonusPercent, step = 10) { bump(); onStatusChange("bonus", it) }
                BuffRow("减伤", status.damageReducePercent, step = 10) { bump(); onStatusChange("reduce", it) }

                GroupLabel("追加伤害", "受击方身上的星陨层数（可取消计入）")
                Row(verticalAlignment = Alignment.CenterVertically) {
                    Text("星陨印记", style = MaterialTheme.typography.labelSmall, color = LoyThemeColors.TextPrimary)
                    Spacer(Modifier.weight(1f))
                    StepButton("−") { bump(); onStarfallChange((starfallStacks - 1).coerceAtLeast(0)) }
                    Text(
                        text = "$starfallStacks 层",
                        style = MaterialTheme.typography.labelLarge,
                        textAlign = TextAlign.Center,
                        modifier = Modifier.width(48.dp),
                    )
                    StepButton("+") { bump(); onStarfallChange((starfallStacks + 1).coerceAtMost(20)) }
                    Spacer(Modifier.width(8.dp))
                    Text("计入", style = MaterialTheme.typography.labelSmall, color = LoyThemeColors.TextTertiary)
                    Switch(
                        checked = starfallIncluded,
                        onCheckedChange = { bump(); onStarfallIncluded(it) },
                        modifier = Modifier.height(22.dp),
                    )
                }
                // 触发来源（CORR-BATTLE-073）：物/魔基准跟触发伤害类型；自动 = 较高攻击项估算
                Row(horizontalArrangement = Arrangement.spacedBy(4.dp)) {
                    TypeChip("自动", starfallTrigger == "auto", Modifier.weight(1f)) { bump(); onStarfallTriggerChange("auto") }
                    TypeChip("物攻", starfallTrigger == "physical", Modifier.weight(1f)) { bump(); onStarfallTriggerChange("physical") }
                    TypeChip("魔攻", starfallTrigger == "magical", Modifier.weight(1f)) { bump(); onStarfallTriggerChange("magical") }
                }
            }
        }

        if (!expanded) {
            Row(
                modifier = Modifier.fillMaxWidth(),
                horizontalArrangement = Arrangement.spacedBy(4.dp),
            ) {
                if (chips.isEmpty()) {
                    Text("未设置增益", style = MaterialTheme.typography.labelSmall, color = LoyThemeColors.TextTertiary)
                } else {
                    chips.take(4).forEach { TagChip(it) }
                    if (chips.size > 4) TagChip("+${chips.size - 4}")
                }
            }
        }

        Row(
            modifier = Modifier
                .fillMaxWidth()
                .clickable { expanded = !expanded },
            verticalAlignment = Alignment.CenterVertically,
        ) {
            Text(
                text = if (expanded) "收起" else "展开全部",
                style = MaterialTheme.typography.labelSmall,
                color = LoyThemeColors.Primary,
            )
            Icon(
                imageVector = if (expanded) Icons.Filled.ExpandLess else Icons.Filled.ExpandMore,
                contentDescription = null,
                tint = LoyThemeColors.Primary,
                modifier = Modifier.size(16.dp),
            )
        }
    }
}

private fun typeOverrideLabel(value: String): String = when (value) {
    "resist" -> "×0.5"
    "normal" -> "×1"
    "weak" -> "×2"
    "double" -> "×4"
    else -> "自动"
}

@Composable
private fun SideChip(text: String, selected: Boolean, onClick: () -> Unit) {
    Text(
        text = text,
        style = MaterialTheme.typography.labelSmall.copy(fontSize = 9.sp),
        color = if (selected) Color.White else LoyThemeColors.TextSecondary,
        modifier = Modifier
            .clip(RoundedCornerShape(Tokens.Radius.Chip))
            .background(if (selected) LoyThemeColors.Primary else MaterialTheme.colorScheme.surfaceVariant.copy(alpha = 0.6f))
            .clickable(onClick = onClick)
            .padding(horizontal = 8.dp, vertical = 4.dp),
    )
}

@Composable
private fun TypeChip(text: String, selected: Boolean, modifier: Modifier = Modifier, onClick: () -> Unit) {
    Box(
        modifier = modifier
            .height(30.dp)
            .clip(RoundedCornerShape(Tokens.Radius.Chip))
            .background(if (selected) LoyThemeColors.Primary else MaterialTheme.colorScheme.surfaceVariant.copy(alpha = 0.6f))
            .clickable(onClick = onClick),
        contentAlignment = Alignment.Center,
    ) {
        Text(
            text = text,
            style = MaterialTheme.typography.labelSmall.copy(fontSize = 9.sp),
            color = if (selected) Color.White else LoyThemeColors.TextSecondary,
        )
    }
}

private fun signed(value: Int, unit: String = "%"): String =
    if (value > 0) "+$value$unit" else "$value$unit"

@Composable
private fun GroupLabel(title: String, hint: String) {
    Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(6.dp)) {
        Text(title, style = MaterialTheme.typography.labelSmall, color = LoyThemeColors.TextTertiary)
        Text(hint, style = MaterialTheme.typography.labelSmall.copy(fontSize = 9.sp), color = LoyThemeColors.TextFourth)
    }
}

@Composable
private fun BuffRow(
    label: String,
    value: Int,
    step: Int = 10,
    unit: String = "%",
    /** 行首高亮（特性威力行亮态 = `TraitActive` 令牌，B50）。 */
    accent: Boolean = false,
    onChange: (Int) -> Unit,
) {
    Row(
        modifier = Modifier.height(34.dp),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        Text(
            label,
            style = MaterialTheme.typography.labelSmall,
            color = if (accent) LoyThemeColors.TraitActive else LoyThemeColors.TextPrimary,
        )
        Spacer(Modifier.weight(1f))
        StepButton("−") { onChange((value - step).coerceAtLeast(-100)) }
        Text(
            text = signed(value, unit),
            style = MaterialTheme.typography.labelLarge,
            fontWeight = FontWeight.SemiBold,
            textAlign = TextAlign.Center,
            modifier = Modifier.width(56.dp),
            color = if (value == 0) LoyThemeColors.TextTertiary else LoyThemeColors.TextPrimary,
        )
        StepButton("+") { onChange((value + step).coerceAtMost(300)) }
    }
}

/** 上回合系别补条件全集（与引擎 ElementType 18 系一致；zh 标签复用 [typeLabel]）。 */
private val LAST_TURN_ELEMENTS = listOf(
    "normal", "grass", "fire", "water", "light", "ground", "ice", "dragon", "electric",
    "poison", "bug", "fighting", "flying", "cute", "ghost", "dark", "machine", "phantom",
)

/**
 * 「上回合双方用过的系别」补条件 chips（B50 · ADR-315 §四；对齐 Web TraitPowerChip
 * 展开面板的同名交互）。勾选即重算——依赖该上下文的特性（热成像 / 冷光源等）
 * 由 determinate=false 转为可判定。
 */
@OptIn(ExperimentalLayoutApi::class)
@Composable
private fun LastTurnTypeChips(
    selected: List<String>,
    onToggle: (String) -> Unit,
) {
    Column(verticalArrangement = Arrangement.spacedBy(2.dp)) {
        Text(
            "上回合双方用过的系别",
            style = MaterialTheme.typography.labelSmall.copy(fontSize = 9.sp),
            color = LoyThemeColors.TextTertiary,
        )
        FlowRow(
            horizontalArrangement = Arrangement.spacedBy(4.dp),
            verticalArrangement = Arrangement.spacedBy(4.dp),
        ) {
            LAST_TURN_ELEMENTS.forEach { element ->
                TypeChip(typeLabel(element), element in selected) { onToggle(element) }
            }
        }
    }
}

// ────────────────────────────── 结果条 ──────────────────────────────

@Composable
private fun ResultBar(
    total: Int,
    perHit: Int,
    hits: Int,
    hpPercent: Double,
    starfall: Int,
    onOpen: () -> Unit,
    modifier: Modifier = Modifier,
) {
    Row(
        modifier = modifier
            .fillMaxWidth()
            .background(LoyThemeColors.Surface)
            .padding(horizontal = Tokens.Spacing.Lg, vertical = Tokens.Spacing.Md),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        Column {
            Text("总伤害", style = MaterialTheme.typography.labelSmall.copy(fontSize = 10.sp), color = LoyThemeColors.TextTertiary)
            Row(verticalAlignment = Alignment.Bottom) {
                Text(
                    text = "%,d".format(total),
                    style = MaterialTheme.typography.headlineSmall,
                    fontWeight = FontWeight.Bold,
                    color = LoyThemeColors.Accent,
                )
                Spacer(Modifier.width(6.dp))
                Text(
                    text = "%.1f%% HP".format(hpPercent),
                    style = MaterialTheme.typography.labelSmall,
                    color = LoyThemeColors.TextSecondary,
                    modifier = Modifier.padding(bottom = 4.dp),
                )
            }
            Text(
                text = "单段 $perHit × $hits" + if (starfall > 0) " · 星陨 +$starfall" else "",
                style = MaterialTheme.typography.labelSmall.copy(fontSize = 9.sp),
                color = LoyThemeColors.TextTertiary,
            )
        }
        Spacer(Modifier.weight(1f))
        Text(
            text = "查看过程",
            style = MaterialTheme.typography.labelLarge,
            color = Color.White,
            modifier = Modifier
                .clip(RoundedCornerShape(Tokens.Radius.Md))
                .background(LoyThemeColors.Primary)
                .clickable(onClick = onOpen)
                .padding(horizontal = 14.dp, vertical = 10.dp),
        )
    }
}

// ────────────────────────────── 结果页（纯呈现） ──────────────────────────────

@Composable
private fun DamageResultOverlay(
    myPet: PetForm?,
    enemyPet: PetForm?,
    myNature: String,
    enemyNature: String,
    myIvs: List<Int>,
    enemyIvs: List<Int>,
    outcome: DamageOutcome?,
    hits: Int,
    starfall: StarfallOutcome?,
    /** 特性威力行状态（B50：计算过程插「特性威力」步）。 */
    traitState: TraitRowState?,
    total: Int,
    enemyHp: Int,
    hpPercent: Double,
    onClose: () -> Unit,
    onShare: () -> Unit,
) {
    val steps = remember(outcome, starfall, traitState) { buildSteps(outcome, starfall, traitState) }

    Column(
        modifier = Modifier
            .fillMaxSize()
            .background(LoyThemeColors.Background)
            .verticalScroll(rememberScrollState())
            .padding(horizontal = Tokens.Spacing.Lg),
        verticalArrangement = Arrangement.spacedBy(Tokens.Spacing.Sm),
    ) {
        Row(verticalAlignment = Alignment.CenterVertically) {
            IconButton(onClick = onClose) {
                Icon(Icons.AutoMirrored.Filled.ArrowBack, contentDescription = "返回")
            }
            Text("计算过程", style = MaterialTheme.typography.titleMedium, fontWeight = FontWeight.Bold)
            Spacer(Modifier.weight(1f))
            IconButton(onClick = onShare) {
                Icon(Icons.Filled.Share, contentDescription = "分享")
            }
        }

        // 双方配置（性格 / 个体 / 加点）
        Row(
            modifier = Modifier
                .fillMaxWidth()
                .clip(RoundedCornerShape(Tokens.Radius.Lg))
                .background(LoyThemeColors.Surface)
                .padding(Tokens.Spacing.Md),
            horizontalArrangement = Arrangement.spacedBy(Tokens.Spacing.Sm),
        ) {
            PetSummary(myPet, natureName(myNature), myIvs, Modifier.weight(1f))
            Text("→", color = LoyThemeColors.Accent, style = MaterialTheme.typography.labelLarge)
            PetSummary(enemyPet, natureName(enemyNature), enemyIvs, Modifier.weight(1f))
        }

        // 主结果
        Column(
            modifier = Modifier
                .fillMaxWidth()
                .clip(RoundedCornerShape(Tokens.Radius.Xl))
                .background(LoyThemeColors.Surface)
                .padding(Tokens.Spacing.Lg),
            verticalArrangement = Arrangement.spacedBy(6.dp),
        ) {
            Text(
                text = "直接威力 · ${outcome?.skillName ?: "-"} · ${hits} 连击",
                style = MaterialTheme.typography.labelSmall,
                color = LoyThemeColors.TextTertiary,
            )
            Row(verticalAlignment = Alignment.Bottom) {
                Text(
                    text = "%,d".format(total),
                    style = MaterialTheme.typography.displaySmall,
                    fontWeight = FontWeight.Bold,
                    color = LoyThemeColors.Accent,
                )
                Spacer(Modifier.weight(1f))
                Text(
                    text = "%.1f%% HP".format(hpPercent),
                    style = MaterialTheme.typography.titleMedium,
                    fontWeight = FontWeight.SemiBold,
                )
            }
            Text(
                text = "单段 ${outcome?.damage ?: 0} × $hits" + if (starfall != null) " · 星陨 +${starfall.damage}" else "",
                style = MaterialTheme.typography.labelSmall,
                color = LoyThemeColors.TextSecondary,
            )
            Box(
                modifier = Modifier
                    .fillMaxWidth()
                    .height(8.dp)
                    .clip(RoundedCornerShape(Tokens.Radius.Pill))
                    .background(MaterialTheme.colorScheme.surfaceVariant),
            ) {
                Box(
                    modifier = Modifier
                        .fillMaxWidth((hpPercent / 100.0).coerceIn(0.0, 1.0).toFloat())
                        .height(8.dp)
                        .background(LoyThemeColors.Accent),
                )
            }
        }

        // 6 步
        Column(
            modifier = Modifier
                .fillMaxWidth()
                .clip(RoundedCornerShape(Tokens.Radius.Xl))
                .background(LoyThemeColors.Surface)
                .padding(Tokens.Spacing.Md),
            verticalArrangement = Arrangement.spacedBy(2.dp),
        ) {
            Row(verticalAlignment = Alignment.CenterVertically) {
                Text("计算过程", style = MaterialTheme.typography.labelSmall, color = LoyThemeColors.TextSecondary)
                Spacer(Modifier.width(6.dp))
                Text("${steps.size} 步", style = MaterialTheme.typography.labelSmall, color = LoyThemeColors.TextTertiary)
                Spacer(Modifier.weight(1f))
                Text("中间量不取整", style = MaterialTheme.typography.labelSmall.copy(fontSize = 9.sp), color = LoyThemeColors.TextTertiary)
            }
            steps.forEachIndexed { index, step ->
                StepRow(index + 1, step.title, step.formula, step.value, highlight = index == steps.lastIndex)
            }
        }

        // 击杀提示
        if (enemyHp > 0) {
            val remain = enemyHp - total
            Row(
                modifier = Modifier
                    .fillMaxWidth()
                    .clip(RoundedCornerShape(Tokens.Radius.Md))
                    .background(LoyThemeColors.WarningBg)
                    .padding(horizontal = Tokens.Spacing.Md, vertical = Tokens.Spacing.Sm),
            ) {
                Text(
                    text = if (remain > 0) {
                        "未击杀 · 还差 %,d（%.1f%%）".format(remain, remain * 100.0 / enemyHp)
                    } else {
                        "已击杀 · 溢出 %,d".format(-remain)
                    },
                    style = MaterialTheme.typography.labelSmall,
                    color = LoyThemeColors.Accent,
                )
            }
        }

        Spacer(Modifier.height(Tokens.Spacing.Xl))
    }
}

@Composable
private fun PetSummary(pet: PetForm?, nature: String, ivs: List<Int>, modifier: Modifier = Modifier) {
    Column(modifier = modifier, verticalArrangement = Arrangement.spacedBy(2.dp)) {
        Text(
            text = pet?.petName ?: "未选择",
            style = MaterialTheme.typography.labelLarge,
            fontWeight = FontWeight.Bold,
            maxLines = 1,
            overflow = TextOverflow.Ellipsis,
        )
        Text(
            text = "Lv.60 ★5 · $nature",
            style = MaterialTheme.typography.labelSmall.copy(fontSize = 9.sp),
            color = LoyThemeColors.TextTertiary,
        )
        Text(
            text = "个体 " + ivs.take(6).joinToString("/") { it.toString() },
            style = MaterialTheme.typography.labelSmall.copy(fontSize = 9.sp),
            color = LoyThemeColors.TextFourth,
        )
    }
}

private data class CalcStep(val title: String, val formula: String, val value: String)

/** 特性行展示值（手动优先，对齐 Web TraitPowerChip shownPercent）。 */
private fun traitShownPercent(state: TraitRowState): Double =
    if (state.manualPercent != 0) state.manualPercent.toDouble() else state.appliedPercent

/** 由引擎回传的分段结构生成计算步骤（步骤口径 = Rust damage-core，禁止在此重算）。
 *  B50：攻击方有特性时插「特性威力」步（含 0% 与未知态——缺口可见，L1-019）。 */
private fun buildSteps(outcome: DamageOutcome?, starfall: StarfallOutcome?, traitState: TraitRowState? = null): List<CalcStep> {
    val list = mutableListOf<CalcStep>()
    if (outcome != null) {
        list += CalcStep("基础威力区", "原始威力 + 固定增减", outcome.basePowerZone.toString())
        traitState?.takeIf { it.traitName != null }?.let { ts ->
            val percent = traitShownPercent(ts)
            list += CalcStep(
                "特性威力 · ${ts.traitName}",
                traitStatusText(ts),
                "${if (percent > 0) "+" else ""}${"%.0f".format(percent)}%",
            )
        }
        list += CalcStep("有效威力", "× (1 + 技能威力%) × (1 + 特性威力%)", outcome.effectivePower.toString())
        list += CalcStep("显示威力", "× 本系 × 克制 × 攻防等级", "%.1f".format(outcome.displayPower))
        list += CalcStep(
            "攻防比 × 等级",
            "${outcome.attackValue} ÷ ${outcome.defenseValue} × %.4f".format(outcome.levelCoefficient),
            "%.1f".format(outcome.attackValue.toDouble() / outcome.defenseValue * outcome.levelCoefficient),
        )
        list += CalcStep("最终伤害（向下取整）", "%.1f → floor".format(outcome.rawDamage), outcome.damage.toString())
    }
    if (starfall != null) {
        list += CalcStep(
            "星陨印记 ${starfall.stacks} 层",
            "威力 ${starfall.power} × %.4f × %.4f（等级系数）".format(
                starfall.attackDefenseRankModifier,
                starfall.levelCoefficient,
            ),
            starfall.damage.toString(),
        )
    }
    return list
}

@Composable
private fun StepRow(index: Int, title: String, formula: String, value: String, highlight: Boolean) {
    Row(
        modifier = Modifier
            .fillMaxWidth()
            .height(46.dp),
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(9.dp),
    ) {
        Box(
            modifier = Modifier
                .size(18.dp)
                .clip(RoundedCornerShape(Tokens.Radius.Pill))
                .background(if (highlight) LoyThemeColors.WarningBg else LoyThemeColors.PrimarySoft),
            contentAlignment = Alignment.Center,
        ) {
            Text(
                text = index.toString(),
                style = MaterialTheme.typography.labelSmall.copy(fontSize = 9.sp),
                color = if (highlight) LoyThemeColors.Accent else LoyThemeColors.Primary,
            )
        }
        Column(Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(2.dp)) {
            Text(title, style = MaterialTheme.typography.labelSmall.copy(fontSize = 9.sp), color = LoyThemeColors.TextTertiary)
            Text(formula, style = MaterialTheme.typography.labelSmall.copy(fontSize = 10.sp), color = LoyThemeColors.TextSecondary)
        }
        Text(
            text = value,
            style = MaterialTheme.typography.labelLarge,
            fontWeight = FontWeight.SemiBold,
            color = if (highlight) LoyThemeColors.Accent else LoyThemeColors.TextPrimary,
        )
    }
}

/** 个体值键序（与 Rust 六维一致）：hp / attack / magicAttack / defense / magicDefense / speed。 */
private val IV_KEYS = listOf("hp", "attack", "magicAttack", "defense", "magicDefense", "speed")

private fun ivMap(ivs: List<Int>): Map<String, Int> =
    IV_KEYS.mapIndexed { index, key -> key to ivs.getOrElse(index) { 0 } }.toMap()

private fun ivIndex(key: String): Int = IV_KEYS.indexOf(key).coerceAtLeast(0)

// ────────────────────────────── 分享卡（9:16 · 含二维码） ──────────────────────────────

/** 计算器落地页（分享卡二维码指向）。[TODO] 最终域名待定，改此处即可。 */
private const val CALC_SHARE_URL = "https://loyshowdown.com/damage"

/**
 * 分享卡预览 + 导出（录制层固定 9:16，导出按设备宽度等比放大）。
 *
 * 复用既有的 `capturePngBytes` / `sharePngFile` / `savePngToGallery`，
 * 二维码复用 zxing（与 TraitRatingShareScreen 同一套，L2-009 优先复用）。
 */
@Composable
private fun DamageSharePoster(
    total: Int,
    perHit: Int,
    hits: Int,
    hpPercent: Double,
    myPet: PetForm?,
    enemyPet: PetForm?,
    myNature: String,
    enemyNature: String,
    steps: List<CalcStep>,
    onClose: () -> Unit,
) {
    val layer = rememberGraphicsLayer()
    val context = LocalContext.current
    val scope = rememberCoroutineScope()
    var busy by remember { mutableStateOf(false) }
    val qr = remember { generateCalcQrBitmap(220) }

    fun export(save: Boolean) {
        scope.launch {
            busy = true
            try {
                val bytes = layer.capturePngBytes() ?: return@launch
                val name = "damage_" + System.currentTimeMillis() + ".png"
                if (save) {
                    val ok = withContext(Dispatchers.IO) { savePngToGallery(context, bytes, name) }
                    Toast.makeText(context, if (ok) "已保存到相册" else "保存失败", Toast.LENGTH_SHORT).show()
                } else {
                    sharePngFile(context, bytes, name, "伤害计算结果")
                }
            } finally {
                busy = false
            }
        }
    }

    Column(
        modifier = Modifier
            .fillMaxSize()
            .background(LoyThemeColors.Background),
    ) {
        Row(
            modifier = Modifier
                .fillMaxWidth()
                .padding(horizontal = Tokens.Spacing.Sm, vertical = Tokens.Spacing.Xs),
            verticalAlignment = Alignment.CenterVertically,
        ) {
            IconButton(onClick = onClose) {
                Icon(Icons.AutoMirrored.Filled.ArrowBack, contentDescription = "返回")
            }
            Text("分享卡", style = MaterialTheme.typography.titleMedium, fontWeight = FontWeight.Bold)
            Spacer(Modifier.weight(1f))
            Text(
                text = "保存",
                style = MaterialTheme.typography.labelLarge,
                color = LoyThemeColors.Primary,
                modifier = Modifier
                    .clip(RoundedCornerShape(Tokens.Radius.Md))
                    .clickable(enabled = !busy) { export(true) }
                    .padding(horizontal = 10.dp, vertical = 6.dp),
            )
            Text(
                text = "分享",
                style = MaterialTheme.typography.labelLarge,
                color = Color.White,
                modifier = Modifier
                    .clip(RoundedCornerShape(Tokens.Radius.Md))
                    .background(LoyThemeColors.Primary)
                    .clickable(enabled = !busy) { export(false) }
                    .padding(horizontal = 12.dp, vertical = 6.dp),
            )
        }

        Box(
            modifier = Modifier
                .fillMaxWidth()
                .weight(1f),
            contentAlignment = Alignment.TopCenter,
        ) {
            Box(
                modifier = Modifier
                    .fillMaxWidth()
                    .aspectRatio(9f / 16f)
                    .padding(Tokens.Spacing.Md)
                    .drawWithContent {
                        layer.record { this@drawWithContent.drawContent() }
                        drawLayer(layer)
                    }
                    .background(LoyThemeColors.Background),
            ) {
                Column(
                    modifier = Modifier
                        .fillMaxSize()
                        .padding(18.dp),
                    verticalArrangement = Arrangement.spacedBy(8.dp),
                ) {
                    Row(verticalAlignment = Alignment.CenterVertically) {
                        Box(
                            Modifier
                                .size(8.dp)
                                .clip(RoundedCornerShape(Tokens.Radius.Pill))
                                .background(LoyThemeColors.Accent),
                        )
                        Spacer(Modifier.width(6.dp))
                        Text(
                            text = "洛克王国 · 伤害计算",
                            fontSize = 10.sp,
                            fontWeight = FontWeight.Medium,
                            color = LoyThemeColors.TextSecondary,
                        )
                        Spacer(Modifier.weight(1f))
                        Text("loy_showdown", fontSize = 7.sp, color = LoyThemeColors.TextFourth)
                    }

                    Row(verticalAlignment = Alignment.CenterVertically) {
                        Column(Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(2.dp)) {
                            Text(
                                text = myPet?.petName ?: "我方",
                                fontSize = 13.sp,
                                fontWeight = FontWeight.Bold,
                                color = LoyThemeColors.TextPrimary,
                            )
                            Text(
                                text = "Lv.60 ★5 · " + natureName(myNature),
                                fontSize = 8.sp,
                                color = LoyThemeColors.TextTertiary,
                            )
                        }
                        Text("VS", fontSize = 9.sp, fontWeight = FontWeight.Bold, color = LoyThemeColors.TextFourth)
                        Column(
                            modifier = Modifier.weight(1f),
                            horizontalAlignment = Alignment.End,
                            verticalArrangement = Arrangement.spacedBy(2.dp),
                        ) {
                            Text(
                                text = enemyPet?.petName ?: "敌方",
                                fontSize = 13.sp,
                                fontWeight = FontWeight.Bold,
                                color = LoyThemeColors.TextPrimary,
                            )
                            Text(
                                text = "Lv.60 ★5 · " + natureName(enemyNature),
                                fontSize = 8.sp,
                                color = LoyThemeColors.TextTertiary,
                            )
                        }
                    }

                    Column(
                        modifier = Modifier
                            .fillMaxWidth()
                            .clip(RoundedCornerShape(Tokens.Radius.Lg))
                            .background(LoyThemeColors.Surface)
                            .padding(horizontal = 12.dp, vertical = 10.dp),
                        verticalArrangement = Arrangement.spacedBy(4.dp),
                    ) {
                        Text("总伤害", fontSize = 8.sp, color = LoyThemeColors.TextTertiary)
                        Text(
                            text = "%,d".format(total),
                            fontSize = 40.sp,
                            fontWeight = FontWeight.Bold,
                            color = LoyThemeColors.Accent,
                        )
                        Text(
                            text = "占生命 %.1f%% · 单段 %d × %d 连击".format(hpPercent, perHit, hits),
                            fontSize = 8.5.sp,
                            color = LoyThemeColors.TextSecondary,
                        )
                        Box(
                            modifier = Modifier
                                .fillMaxWidth()
                                .height(5.dp)
                                .clip(RoundedCornerShape(Tokens.Radius.Pill))
                                .background(LoyThemeColors.Divider.copy(alpha = 0.15f)),
                        ) {
                            Box(
                                modifier = Modifier
                                    .fillMaxWidth((hpPercent / 100.0).coerceIn(0.0, 1.0).toFloat())
                                    .height(5.dp)
                                    .background(LoyThemeColors.Accent),
                            )
                        }
                    }

                    Column(
                        modifier = Modifier
                            .fillMaxWidth()
                            .clip(RoundedCornerShape(Tokens.Radius.Lg))
                            .background(LoyThemeColors.Surface)
                            .padding(horizontal = 12.dp, vertical = 10.dp),
                        verticalArrangement = Arrangement.spacedBy(4.dp),
                    ) {
                        Text("计算过程", fontSize = 8.sp, color = LoyThemeColors.TextTertiary)
                        // B50：插入「特性威力」步后总数可变（6→7+），按实际步数渲染，不再截 6
                        steps.forEachIndexed { index, step ->
                            Row(Modifier.fillMaxWidth(), verticalAlignment = Alignment.CenterVertically) {
                                Text(
                                    text = (index + 1).toString() + "  " + step.title,
                                    fontSize = 7.5.sp,
                                    color = LoyThemeColors.TextSecondary,
                                    modifier = Modifier.weight(1f),
                                    maxLines = 1,
                                )
                                Text(
                                    text = step.value,
                                    fontSize = 8.sp,
                                    fontWeight = FontWeight.SemiBold,
                                    color = if (index == steps.lastIndex) LoyThemeColors.Accent else LoyThemeColors.TextPrimary,
                                )
                            }
                        }
                    }

                    Spacer(Modifier.weight(1f))

                    Row(
                        modifier = Modifier
                            .fillMaxWidth()
                            .clip(RoundedCornerShape(Tokens.Radius.Lg))
                            .background(LoyThemeColors.Surface)
                            .padding(10.dp),
                        verticalAlignment = Alignment.CenterVertically,
                    ) {
                        if (qr != null) {
                            Image(
                                bitmap = qr.asImageBitmap(),
                                contentDescription = null,
                                modifier = Modifier.size(52.dp),
                            )
                        } else {
                            Box(
                                Modifier
                                    .size(52.dp)
                                    .clip(RoundedCornerShape(Tokens.Radius.Md))
                                    .background(LoyThemeColors.PrimarySoft),
                            )
                        }
                        Spacer(Modifier.width(10.dp))
                        Column(verticalArrangement = Arrangement.spacedBy(2.dp)) {
                            Text(
                                text = "扫码打开计算器",
                                fontSize = 9.sp,
                                fontWeight = FontWeight.Medium,
                                color = LoyThemeColors.TextPrimary,
                            )
                            Text(
                                text = "换成你的精灵与技能，复算同一局",
                                fontSize = 7.5.sp,
                                color = LoyThemeColors.TextTertiary,
                            )
                            Text(
                                text = CALC_SHARE_URL.removePrefix("https://"),
                                fontSize = 7.5.sp,
                                color = LoyThemeColors.Primary,
                            )
                        }
                    }

                    Text(
                        text = "结果由 Rust Core 引擎计算 · PVP 60 级平衡口径",
                        fontSize = 7.sp,
                        color = LoyThemeColors.TextFourth,
                    )
                }
            }
        }
    }
}

/** 分享卡二维码（zxing；失败回落文字 + 占位块）。 */
private fun generateCalcQrBitmap(size: Int): Bitmap? = try {
    val hints = mapOf(
        EncodeHintType.MARGIN to 1,
        EncodeHintType.CHARACTER_SET to "UTF-8",
    )
    val matrix = QRCodeWriter().encode(CALC_SHARE_URL, BarcodeFormat.QR_CODE, size, size, hints)
    val pixels = IntArray(size * size)
    for (y in 0 until size) {
        for (x in 0 until size) {
            pixels[y * size + x] = if (matrix.get(x, y)) 0xFF1C1C1C.toInt() else 0xFFFFFFFF.toInt()
        }
    }
    Bitmap.createBitmap(size, size, Bitmap.Config.ARGB_8888).apply { setPixels(pixels, 0, size, 0, 0, size, size) }
} catch (e: Exception) {
    null
}
