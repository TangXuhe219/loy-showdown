package com.loyshowdown.app.overlay

import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.gestures.detectDragGestures
import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.BoxScope
import androidx.compose.foundation.layout.BoxWithConstraints
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.offset
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.alpha
import androidx.compose.ui.draw.clip
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.layout.onGloballyPositioned
import androidx.compose.ui.layout.positionInParent
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.unit.IntOffset
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import com.loyshowdown.app.R
import com.loyshowdown.core.data.constants.SkillAssetMap
import com.loyshowdown.core.ui.components.PetHeadImage
import com.loyshowdown.core.ui.components.SkillIcon
import com.loyshowdown.core.ui.theme.LoyPalette
import com.loyshowdown.core.ui.theme.Tokens
import com.loyshowdown.core.ui.theme.loyPalette
import kotlin.math.roundToInt

/**
 * 悬浮助手·推断页（ADR-206 D2 · B3 Android 形态）。
 *
 * 纯视图（L1-003）：数据来自 [InferencePageModel]（装配层产出），交互态由宿主持有
 * （[InferenceUiState] 经 [onUi] 回传），本文件不含任何引擎/IO 调用。
 *
 * 布局（2026-10-28 用户定稿）：
 * - 双方头像并排、箭头居中指向被攻击方（点击反转）——两侧技能无法同时放下，
 *   同一时刻只显示「攻方」的 7 格技能区；
 * - 每侧 3 只 × 2 行（宽 ≥600dp 时 6 只一行，12 只仍占 2 行），不画 HP 微条；
 * - 技能区 3 列 × 3 行 = 7 技能格 + 2 交互格（随机范围 / 本回合），格子固定；
 * - 二级窗（三场景）另起一层，落在技能区以上区域并随点击方位避让，
 *   **恒不压住被点技能格**；可拖动微调（钳制在页内）。
 *
 * ✅ 符合 L1-003（仅渲染）、L1-007/008（令牌）、L2-017（Compose 单向数据流）
 */

/** 进攻方向（箭头指向被攻击方）。 */
enum class InferenceDirection { MY_ATTACK, ENEMY_ATTACK }

/**
 * 推断页交互态（窗口层 `mutableStateOf` 持有，跨快照保留）。
 *
 * @param popoverDrag 二级窗左上角绝对偏移（px，相对页面左上角；null = 自动位）
 */
data class InferenceUiState(
    val direction: InferenceDirection = InferenceDirection.MY_ATTACK,
    val mySlot: Int = 0,
    val enemySlot: Int = 0,
    val selectedKey: String? = null,
    val randomScope: String? = null,
    val scopePicker: Boolean = false,
    val popoverDrag: IntOffset? = null,
) {
    /** 攻方视角（0=我方 1=敌方）。 */
    val attackerSide: Int get() = if (direction == InferenceDirection.MY_ATTACK) 0 else 1

    fun focusSlot(side: Int): Int = if (side == 0) mySlot else enemySlot

    fun withFocus(side: Int, slot: Int): InferenceUiState =
        if (side == 0) copy(mySlot = slot) else copy(enemySlot = slot)
}

/** 三场景请求入参（宿主据此拼 SnapSkill JSON 调引擎）。 */
data class InferenceRequestSlot(
    val attackerSide: Int,
    val skillKey: String,
    val skillName: String,
    val category: String,
    val energyCost: Int,
)

private val RosterAvatarDp = 30
private val SkillCellHeightDp = 30

/**
 * 推断页主体。
 *
 * @param variants 已算好的三场景（键 = [SkillCell.key]；缺失时点选回调 [onRequestVariants]）
 */
@Composable
fun InferencePage(
    model: InferencePageModel,
    ui: InferenceUiState,
    onUi: (InferenceUiState) -> Unit,
    variants: Map<String, SkillVariantsUi>,
    onRequestVariants: (slot: InferenceRequestSlot) -> Unit,
    /** 攻方愿力冲击行（ADR-313）：我方/敌方各自的数据，按当前攻向择一渲染。 */
    myWishStrike: OverlayWishStrike? = null,
    enemyWishStrike: OverlayWishStrike? = null,
    /** 点受击威胁条 = 切到敌方攻向并打开该技三场景（与桌面 B 同义）。 */
    onThreatClick: ((skillName: String) -> Unit)? = null,
) {
    val attackerSide = ui.attackerSide
    val skills = if (attackerSide == 0) model.mySkills else model.enemySkills
    // ADR-258 / P2.3c：出战身份未判定时**不展示攻方技能面**——错误身份会连带
    // 技能/伤害/合法动作全链错（2026-11-02 实机「场上技能不对」的原始错因）。
    val attackerUnconfirmed =
        if (attackerSide == 0) model.myActiveUnconfirmed else model.enemyActiveUnconfirmed
    val activePet = (if (attackerSide == 0) model.mySide else model.enemySide)
        .pets.getOrNull(ui.focusSlot(attackerSide))
    val defenderPet = (if (attackerSide == 0) model.enemySide else model.mySide)
        .pets.getOrNull(ui.focusSlot(1 - attackerSide))
    // A3 · U2：点替补/未上场宠 = 可查看其身份/配置；**不得**继续展示当前出战宠的技能面
    //（旧实现只换标题，技能格仍是场上那只 ⇒ 「点谁都是同一套技」的错读）。
    val focusOnField = activePet?.onField == true

    BoxWithConstraints(modifier = Modifier.fillMaxSize()) {
        val wide = maxWidth >= 600.dp
        val density = LocalDensity.current
        val pageW = maxWidth
        val pageH = maxHeight
        // 技能区纵向起点（px）：二级窗可用区域 = 页顶到技能区上沿。
        var gridTopPx by remember { mutableStateOf(0) }

        Column(modifier = Modifier.fillMaxSize()) {
            RosterBlock(model = model, ui = ui, onUi = onUi, wide = wide)
            Spacer(Modifier.height(2.dp))
            ColumnHead(
                attackerSide = attackerSide,
                petName = if (attackerUnconfirmed) stringResource(R.string.overlay_inf_unconfirmed)
                else (activePet?.name ?: "—"),
                defenderName = defenderPet?.name ?: "—",
                cells = if (focusOnField) skills else emptyList(),
                skillsKind = if (focusOnField) activePet?.skillsKind else null,
            )
            Spacer(Modifier.height(2.dp))
            if (attackerUnconfirmed) {
                // 不展示技能格：没有协议 on_field 证据时，露出的技能/伤害都是猜的。
                Text(
                    text = stringResource(R.string.overlay_inf_unconfirmed_hint),
                    fontSize = 10.sp,
                    color = com.loyshowdown.core.ui.theme.loyPalette().textTertiary,
                    modifier = Modifier
                        .fillMaxWidth()
                        .padding(vertical = Tokens.Spacing.Sm),
                )
                return@Column
            }
            if (!focusOnField && activePet != null) {
                // A3 · U2：未上场宠可查看身份/配置；技能面不借用场上那只（宁缺勿错）。
                // ADR-383：场下宠追加「若现在换上」的引擎预估（DTO 直出；无 = 不画）。
                val sidePreviews = if (attackerSide == 0) {
                    model.benchEntryPreviews.my
                } else {
                    model.benchEntryPreviews.enemy
                }
                BenchPetInfo(activePet, sidePreviews[activePet.slot.toString()])
                return@Column
            }
            SkillGrid(
                cells = skills,
                selectedKey = ui.selectedKey,
                scopePicker = ui.scopePicker,
                randomObserved = model.randomInfo.observed,
                randomScope = ui.randomScope,
                onClickSkill = { cell ->
                    val sameCell = ui.selectedKey == cell.key && !ui.scopePicker
                    onUi(
                        ui.copy(
                            selectedKey = if (sameCell) null else cell.key,
                            scopePicker = false,
                            popoverDrag = null,
                        ),
                    )
                    if (!sameCell && variants[cell.key] == null && cell.category != "status") {
                        onRequestVariants(
                            InferenceRequestSlot(
                                attackerSide = attackerSide,
                                skillKey = cell.key,
                                skillName = cell.name,
                                category = cell.category,
                                energyCost = cell.energyCost,
                            ),
                        )
                    }
                },
                onRandomScope = {
                    val open = !ui.scopePicker
                    onUi(ui.copy(scopePicker = open, selectedKey = null, popoverDrag = null))
                },
                modifier = Modifier.onGloballyPositioned {
                    gridTopPx = it.positionInParent().y.roundToInt()
                },
            )
            // 愿力冲击（ADR-313）：B 页旧实现缺这一行，2026-11-14 复用 A 的同一渲染。
            val wish = if (attackerSide == 0) myWishStrike else enemyWishStrike
            if (wish != null) {
                Spacer(Modifier.height(Tokens.Spacing.Chip))
                WishStrikeRow(wish = wish, palette = loyPalette())
            }
            // 受击威胁条（ADR-316 D3）：Rust 单点直出，≤4 条；空则整条不渲染。
            if (model.threatRows.isNotEmpty()) {
                Spacer(Modifier.height(Tokens.Spacing.Chip))
                ThreatStrip(rows = model.threatRows, onClick = onThreatClick)
            }
        }

        // ── 二级窗：可用区 = 页顶 .. 技能区上沿（永不压住技能格与底部 tab 行）──
        val popKey = ui.selectedKey
        if (popKey != null || ui.scopePicker) {
            val popW = if (pageW > 560.dp) 520.dp else (pageW - 16.dp).coerceAtLeast(160.dp)
            // 可用高度 = 页顶到技能区上沿（技能区与 tab 行永不被压住）；高度由内容决定，
            // 超出可用高度时窗内滚动（固定高度会裁掉副行/口径行——模拟器实拍发现）。
            val availH = with(density) { gridTopPx.coerceAtLeast(1).toDp() }
            val autoX = with(density) {
                ((pageW - popW).toPx() / 2f).roundToInt().coerceAtLeast(0)
            }
            val maxX = with(density) { (pageW - popW).toPx() }.roundToInt().coerceAtLeast(0)
            var popMeasured by remember { mutableStateOf(0) }
            val maxY = (gridTopPx - popMeasured).coerceAtLeast(0)
            PopoverLayer(
                cell = skills.firstOrNull { it.key == popKey },
                scopePicker = ui.scopePicker,
                randomScope = ui.randomScope,
                attackerSide = attackerSide,
                defenderName = defenderPet?.name ?: "—",
                variants = popKey?.let { variants[it] },
                width = popW,
                maxHeight = availH,
                onMeasured = { popMeasured = it },
                offsetPx = ui.popoverDrag ?: IntOffset(autoX, 0),
                maxX = maxX,
                maxY = maxY,
                onDrag = { onUi(ui.copy(popoverDrag = it)) },
                onClose = {
                    onUi(ui.copy(selectedKey = null, scopePicker = false, popoverDrag = null))
                },
                onScope = { scope -> onUi(ui.copy(randomScope = scope, popoverDrag = null)) },
            )
        }
    }
}

// ── 头像区 ─────────────────────────────────────────────────

@Composable
private fun RosterBlock(
    model: InferencePageModel,
    ui: InferenceUiState,
    onUi: (InferenceUiState) -> Unit,
    wide: Boolean,
) {
    Row(
        modifier = Modifier.fillMaxWidth(),
        verticalAlignment = Alignment.Top,
        horizontalArrangement = Arrangement.spacedBy(4.dp),
    ) {
        SideBlock(
            side = 0,
            pets = model.mySide.pets,
            focusSlot = ui.mySlot,
            onPick = { slot -> onUi(ui.withFocus(0, slot)) },
            wide = wide,
            modifier = Modifier.weight(1f),
        )
        SwapButton(
            enemyAttacking = ui.direction == InferenceDirection.ENEMY_ATTACK,
            onClick = {
                onUi(
                    ui.copy(
                        direction = if (ui.direction == InferenceDirection.MY_ATTACK) {
                            InferenceDirection.ENEMY_ATTACK
                        } else {
                            InferenceDirection.MY_ATTACK
                        },
                        selectedKey = null,
                        scopePicker = false,
                        popoverDrag = null,
                    ),
                )
            },
        )
        SideBlock(
            side = 1,
            pets = model.enemySide.pets,
            focusSlot = ui.enemySlot,
            onPick = { slot -> onUi(ui.withFocus(1, slot)) },
            wide = wide,
            modifier = Modifier.weight(1f),
        )
    }
}

@Composable
private fun SideBlock(
    side: Int,
    pets: List<InferencePet>,
    focusSlot: Int,
    onPick: (Int) -> Unit,
    wide: Boolean,
    modifier: Modifier = Modifier,
) {
    val palette = loyPalette()
    val accent = if (side == 0) palette.primary else Tokens.Colors.Error
    val focusPet = pets.getOrNull(focusSlot)
    val perRow = if (wide) 6 else 3
    Column(modifier = modifier) {
        for (rowStart in 0 until 6 step perRow) {
            Row(
                modifier = Modifier.fillMaxWidth(),
                horizontalArrangement = Arrangement.spacedBy(4.dp),
            ) {
                for (slot in rowStart until minOf(rowStart + perRow, 6)) {
                    PetAvatar(
                        pet = pets.getOrNull(slot),
                        selected = focusSlot == slot,
                        accent = accent,
                        onClick = { onPick(slot) },
                        modifier = Modifier.weight(1f),
                    )
                }
            }
            if (rowStart + perRow < 6) Spacer(Modifier.height(3.dp))
        }
        Spacer(Modifier.height(3.dp))
        CfgLines(side = side, pet = focusPet)
    }
}

@Composable
private fun PetAvatar(
    pet: InferencePet?,
    selected: Boolean,
    accent: Color,
    onClick: () -> Unit,
    modifier: Modifier = Modifier,
) {
    val palette = loyPalette()
    val type = pet?.types?.firstOrNull().orEmpty()
    val tint = if (pet == null) palette.textTertiary else typeColor(type)
    Box(
        modifier = modifier
            .height(RosterAvatarDp.dp)
            .clickable(onClick = onClick),
        contentAlignment = Alignment.Center,
    ) {
        Box(
            modifier = Modifier
                .size(RosterAvatarDp.dp)
                .clip(CircleShape)
                .background(if (pet == null) Color.Transparent else tint.copy(alpha = 0.16f))
                .border(
                    width = if (selected) 2.dp else 1.dp,
                    color = when {
                        selected -> palette.textPrimary
                        pet?.onField == true -> accent
                        else -> tint.copy(alpha = 0.45f)
                    },
                    shape = CircleShape,
                ),
            contentAlignment = Alignment.Center,
        ) {
            if (pet != null && pet.name.isNotBlank()) {
                // 真头像（2026-11-03 P1.1）：head_big → head → 立绘 → 灰爪四级回退，
                // 全部由 core:ui 的 PetHeadImage 单点实现（L2-011 复用，不在此重造）。
                // 此前这里只有 `Text(name.take(2))`，是「6 个圆圈全是文字」的直接原因。
                PetHeadImage(
                    petName = pet.name,
                    formName = pet.formName,
                    formType = pet.formType,
                    primaryType = type.ifBlank { "normal" },
                    size = (RosterAvatarDp - 4).dp,
                    modifier = Modifier
                        .clip(CircleShape)
                        .alpha(if (pet.fainted) 0.35f else 1f),
                )
            } else {
                // 空槽（未揭示）：保持 `?` 占位——不画灰爪，避免与「有名字但没图」混淆。
                Text(
                    text = "?",
                    fontSize = 10.sp,
                    color = palette.textTertiary,
                    maxLines = 1,
                )
            }
            if (pet?.onField == true) {
                Box(
                    modifier = Modifier
                        .align(Alignment.TopEnd)
                        .size(5.dp)
                        .clip(CircleShape)
                        .background(accent),
                )
            }
            if (pet?.fainted == true) {
                Text(
                    text = "✕",
                    fontSize = 9.sp,
                    color = palette.textTertiary,
                    modifier = Modifier.align(Alignment.BottomEnd),
                )
            }
        }
    }
}

/** 配置三行（性格 / 个体 / 特性）：我方确定值；敌方为推断口径，未知不填数字。 */
@Composable
private fun CfgLines(side: Int, pet: InferencePet?) {
    val palette = loyPalette()
    Column(modifier = Modifier.fillMaxWidth()) {
        CfgRow(stringResource(R.string.overlay_inf_nature), pet?.natureText?.takeIf { it.isNotBlank() } ?: "—", palette, side != 0)
        CfgRow(stringResource(R.string.overlay_inf_iv), pet?.ivText?.takeIf { it.isNotBlank() } ?: "—", palette, side != 0)
        val trait = pet?.traitName ?: pet?.traitNameByForm
        CfgRow(
            stringResource(R.string.overlay_inf_trait),
            trait?.takeIf { it.isNotBlank() } ?: if (side == 0) "—"
            else stringResource(R.string.overlay_inf_trait_by_form),
            palette,
            dim = trait.isNullOrBlank(),
        )
    }
}

@Composable
private fun CfgRow(k: String, v: String, palette: LoyPalette, dim: Boolean) {
    // 8sp + 明确 lineHeight：横屏 sheet 的纵向预算按「3 行 ≤ 33dp」核算，
    // 默认行高会把配置条撑到 60dp 以上、把技能格挤出可视区。
    Row(horizontalArrangement = Arrangement.spacedBy(4.dp)) {
        Text(k, fontSize = 8.sp, lineHeight = 10.sp, color = palette.textTertiary)
        Text(
            v,
            fontSize = 8.sp,
            lineHeight = 10.sp,
            color = if (dim) palette.textSecondary else palette.textPrimary,
            maxLines = 1,
            overflow = TextOverflow.Ellipsis,
        )
    }
}

@Composable
private fun SwapButton(enemyAttacking: Boolean, onClick: () -> Unit) {
    val palette = loyPalette()
    Column(
        modifier = Modifier
            .width(38.dp)
            .clip(RoundedCornerShape(9.dp))
            .background(palette.backgroundSecondary.copy(alpha = 0.85f))
            .border(1.dp, palette.divider, RoundedCornerShape(9.dp))
            .clickable(onClick = onClick)
            .padding(vertical = 3.dp),
        horizontalAlignment = Alignment.CenterHorizontally,
    ) {
        Text(
            text = if (enemyAttacking) "←" else "→",
            fontSize = 14.sp,
            color = palette.textPrimary,
        )
        Text(
            text = if (enemyAttacking) stringResource(R.string.overlay_inf_enemy_attacks)
            else stringResource(R.string.overlay_inf_my_attacks),
            fontSize = 8.sp,
            color = palette.textSecondary,
            maxLines = 1,
        )
    }
}

// ── 技能区 ─────────────────────────────────────────────────

@Composable
private fun BenchPetInfo(pet: InferencePet, preview: BenchEntryPreviewView? = null) {
    val palette = loyPalette()
    val traitLabel = stringResource(R.string.overlay_inf_trait)
    val natureLabel = stringResource(R.string.overlay_inf_nature)
    val ivLabel = stringResource(R.string.overlay_inf_iv)
    val speedLabel = stringResource(R.string.overlay_inf_speed)
    val facts = buildList {
        pet.formName?.takeIf { it.isNotBlank() }?.let { add(it) }
        if (pet.types.isNotEmpty()) add(pet.types.joinToString("/"))
        pet.traitName?.takeIf { it.isNotBlank() }?.let { add("$traitLabel $it") }
        pet.natureText?.takeIf { it.isNotBlank() }?.let { add("$natureLabel $it") }
        pet.ivText?.takeIf { it.isNotBlank() }?.let { add("$ivLabel $it") }
        if (pet.speedKnown && pet.speed != null) add("$speedLabel ${pet.speed}")
    }
    Column(verticalArrangement = Arrangement.spacedBy(2.dp)) {
        Text(
            text = stringResource(R.string.overlay_inf_bench_title, pet.name),
            fontSize = 10.sp,
            fontWeight = FontWeight.Bold,
            color = palette.textPrimary,
        )
        if (pet.fainted) {
            Text(
                text = stringResource(R.string.overlay_inf_bench_fainted),
                fontSize = 9.sp,
                color = palette.error,
            )
        }
        if (facts.isNotEmpty()) {
            Text(
                text = facts.joinToString(" · "),
                fontSize = 9.sp,
                color = palette.textSecondary,
            )
        }
        Text(
            text = stringResource(R.string.overlay_inf_bench_skills),
            fontSize = 9.sp,
            color = palette.textTertiary,
            modifier = Modifier.padding(top = Tokens.Spacing.Xs),
        )
        // ADR-383：替补入场预估卡（只有引擎判定 changed 才画；不显示「比当前」增量）。
        if (preview != null && preview.changed) {
            BenchEntryPreviewCard(pet = pet, preview = preview)
        }
    }
}

/**
 * 替补入场预估卡（ADR-383）——**只渲染 DTO**，不调引擎、不重算。
 *
 * 口径（用户 2026-11-22 拍板）：次数自动读取（真实对局由引擎按协议计数）；
 * 默认按「现在换上并使用进化之力」；不显示「比当前 60 级/未首领化」增量。
 */
@Composable
private fun BenchEntryPreviewCard(pet: InferencePet, preview: BenchEntryPreviewView) {
    val palette = loyPalette()
    val traitText = preview.traitName?.let { name ->
        val old = preview.originalTraitName
        if (old != null && old.isNotBlank() && old != name) "$old → $name" else name
    }
    Column(
        modifier = Modifier
            .padding(top = Tokens.Spacing.Sm)
            .fillMaxWidth()
            .clip(RoundedCornerShape(6.dp))
            .background(palette.surfaceSecondary)
            .padding(horizontal = 6.dp, vertical = 4.dp),
        verticalArrangement = Arrangement.spacedBy(2.dp),
    ) {
        Row(
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.spacedBy(4.dp),
        ) {
            Text(
                text = "替补入场预估",
                fontSize = 9.sp,
                fontWeight = FontWeight.Bold,
                color = palette.textPrimary,
            )
            Text(text = pet.name, fontSize = 9.sp, color = palette.textPrimary)
            Text(
                text = "若现在换上${if (preview.assumedEvolution) "并使用进化之力" else ""}" +
                    " · 预估 Lv.${preview.projectedLevel}",
                fontSize = 9.sp,
                color = palette.textSecondary,
            )
        }
        val traitLine = listOfNotNull(
            traitText,
            preview.reason?.takeIf { preview.branchPending },
        ).joinToString(" · ")
        if (traitLine.isNotBlank()) {
            Text(text = traitLine, fontSize = 9.sp, color = palette.textSecondary)
        }
        preview.rows.forEach { row ->
            Row(
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.spacedBy(4.dp),
            ) {
                Text(
                    text = row.name,
                    fontSize = 9.sp,
                    color = palette.textPrimary,
                    maxLines = 1,
                    overflow = TextOverflow.Ellipsis,
                    modifier = Modifier.weight(1f),
                )
                Text(text = "${row.energyCost} 能", fontSize = 9.sp, color = palette.textSecondary)
                Text(
                    text = row.damage.toString(),
                    fontSize = 9.sp,
                    fontWeight = FontWeight.Medium,
                    color = palette.primary,
                )
                Text(
                    text = String.format(java.util.Locale.US, "%.1f%%", row.hpPercent),
                    fontSize = 9.sp,
                    color = palette.textSecondary,
                )
            }
        }
        if (preview.incomingMultiplier > 1.0001) {
            Text(
                text = String.format(
                    java.util.Locale.US,
                    "入场承伤 ×%.2f",
                    preview.incomingMultiplier,
                ),
                fontSize = 9.sp,
                color = palette.error,
            )
        }
        Text(
            text = "预估，不作为真值；实际入场以协议等级为准。",
            fontSize = 9.sp,
            color = palette.textTertiary,
        )
    }
}

@Composable
private fun ColumnHead(
    attackerSide: Int,
    petName: String,
    defenderName: String,
    cells: List<SkillCell>,
    skillsKind: String? = null,
) {
    val palette = loyPalette()
    val observed = cells.count { it.evidence == SkillEvidence.OBSERVED }
    val roll = cells.count { it.marker == SkillMarker.RANDOM }
    val threat = cells.count { it.marker == SkillMarker.THREAT }
    val tagColor = if (attackerSide == 0) palette.primary else Tokens.Colors.Error
    Row(
        modifier = Modifier.fillMaxWidth(),
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(4.dp),
    ) {
        Text(
            text = if (attackerSide == 0) stringResource(R.string.overlay_inf_my_offense)
            else stringResource(R.string.overlay_inf_enemy_offense),
            fontSize = 9.sp,
            fontWeight = FontWeight.Bold,
            color = tagColor,
            modifier = Modifier
                .clip(RoundedCornerShape(4.dp))
                .background(tagColor.copy(alpha = 0.12f))
                .padding(horizontal = 4.dp, vertical = 1.dp),
        )
        Text(
            text = if (attackerSide == 0) {
                stringResource(R.string.overlay_inf_head_my, petName)
            } else {
                stringResource(
                    R.string.overlay_inf_head_enemy,
                    petName,
                    defenderName,
                    observed,
                    roll,
                    threat,
                )
            },
            fontSize = 9.sp,
            color = palette.textSecondary,
            maxLines = 1,
            overflow = TextOverflow.Ellipsis,
            modifier = Modifier.weight(1f, fill = false),
        )
        // ADR-253：技能面来源标注——全部已实测才不标；其余一律明示「未校准 + 来源」，
        // 防把图鉴学习面 / 使用率 / 威胁排序当成实测携带面（L1-019，与桌面 2026-11-01 同口径）。
        skillSourceBadge(cells, skillsKind)?.let { badge ->
            Text(
                text = badge,
                fontSize = 8.sp,
                color = palette.warning,
                maxLines = 1,
                modifier = Modifier
                    .clip(RoundedCornerShape(4.dp))
                    .background(palette.warning.copy(alpha = 0.12f))
                    .padding(horizontal = 4.dp, vertical = 1.dp),
            )
        }
    }
}

/**
 * 技能区来源标签（ADR-253 · 2026-11-02）。
 *
 * 返回 null = 全部格已实测（不标）；否则给「未校准·来源」短语。
 * 判定只看格自身证据（[SkillCell.evidence] / [SkillCell.marker] / [SkillCell.shareText]），
 * 不猜测——没有来源证据就走最保守的「图鉴面」。
 */
@Composable
internal fun skillSourceBadge(cells: List<SkillCell>, skillsKind: String? = null): String? {
    // PanelSnapshot 的 skillsKind 是**来源级**证据（契约 §3），优先于逐格启发式：
    // assumed = 图鉴/使用率兜底，必须显式标「推测」；pool/engine 同理明示来源。
    when (skillsKind) {
        "assumed" -> return stringResource(R.string.overlay_badge_assumed)
        "pool" -> return stringResource(R.string.overlay_badge_pool)
        "engine" -> return stringResource(R.string.overlay_badge_engine)
    }
    if (cells.isEmpty()) return null
    val observed = cells.count { it.evidence == SkillEvidence.OBSERVED }
    if (observed == cells.size) return null
    if (observed > 0) return stringResource(R.string.overlay_badge_partial)
    return when {
        cells.any { it.marker == SkillMarker.THREAT } -> stringResource(R.string.overlay_badge_threat)
        // 「本服」是**数据串**前缀（服务器统计来源标注），不是展示文案，保持匹配原样（L1-019）。
        cells.any { it.shareText?.startsWith("本服") == true } ->
            stringResource(R.string.overlay_badge_usage)
        else -> stringResource(R.string.overlay_badge_learnset)
    }
}

@Composable
private fun SkillGrid(
    cells: List<SkillCell>,
    selectedKey: String?,
    scopePicker: Boolean,
    randomObserved: Boolean,
    randomScope: String?,
    onClickSkill: (SkillCell) -> Unit,
    onRandomScope: () -> Unit,
    modifier: Modifier = Modifier,
) {
    Column(modifier = modifier.fillMaxWidth(), verticalArrangement = Arrangement.spacedBy(3.dp)) {
        for (row in 0 until 3) {
            Row(
                modifier = Modifier.fillMaxWidth(),
                horizontalArrangement = Arrangement.spacedBy(3.dp),
            ) {
                for (col in 0 until 3) {
                    val idx = row * 3 + col
                    val cell = cells.getOrNull(idx)
                    when {
                        cell != null -> SkillCellView(
                            cell = cell,
                            selected = selectedKey == cell.key,
                            onClick = { onClickSkill(cell) },
                            modifier = Modifier.weight(1f),
                        )

                        idx == 7 -> CtrlCell(
                            label = stringResource(R.string.overlay_inf_random_scope),
                            value = if (!randomObserved) stringResource(R.string.overlay_inf_unobserved)
                            else randomScope?.let { typeLabelRes(it) }
                                ?: stringResource(R.string.overlay_inf_any),
                            enabled = randomObserved,
                            selected = scopePicker,
                            onClick = onRandomScope,
                            modifier = Modifier.weight(1f),
                        )

                        idx == 8 -> CtrlCell(
                            label = stringResource(R.string.overlay_inf_this_round),
                            value = if (randomObserved && randomScope != null) stringResource(R.string.overlay_inf_narrowed)
                            else "—",
                            enabled = false,
                            selected = false,
                            onClick = {},
                            modifier = Modifier.weight(1f),
                        )

                        else -> Spacer(Modifier.weight(1f))
                    }
                }
            }
        }
    }
}

/**
 * 受击威胁条（ADR-316 D3）：Rust `threat_ko_rows` 单点直出，≤4 条。
 *
 * 2026-11-14：Android B 页此前只声明 `InferencePageModel.threatRows` 而从不渲染
 * （相对 A 面板的功能回退，翻默认形态前补齐）。本组件只排版：不排序 / 不截断 /
 * 不换单位（L1-016）；空数组由调用方整条不渲染（不补 0、不猜）。
 */
@Composable
private fun ThreatStrip(rows: List<ThreatKoRow>, onClick: ((String) -> Unit)?) {
    val palette = loyPalette()
    Row(
        modifier = Modifier
            .fillMaxWidth()
            .horizontalScroll(rememberScrollState()),
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(Tokens.Spacing.Xs),
    ) {
        Text(
            text = stringResource(R.string.overlay_threat_table),
            fontSize = Tokens.Text.TinySize,
            color = palette.textTertiary,
        )
        rows.forEach { row ->
            val ko = row.koTurns?.let {
                stringResource(R.string.overlay_threat_ko_short, it)
            }
            Row(
                modifier = Modifier
                    .clip(RoundedCornerShape(Tokens.Radius.R6))
                    .background(palette.backgroundSecondary.copy(alpha = 0.8f))
                    .then(
                        if (onClick != null) Modifier.clickable { onClick(row.name) } else Modifier,
                    )
                    .padding(horizontal = Tokens.Spacing.Xs, vertical = Tokens.Spacing.Hairline),
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.spacedBy(Tokens.Spacing.Micro),
            ) {
                Text(
                    text = row.name,
                    fontSize = Tokens.Text.TinySize,
                    color = palette.textPrimary,
                    maxLines = 1,
                )
                Text(
                    text = if (ko != null) {
                        "${formatPercentValue(row.hpPctMax)}% · $ko"
                    } else {
                        "${formatPercentValue(row.hpPctMax)}%"
                    },
                    fontSize = Tokens.Text.TinySize,
                    color = if ((row.koTurns ?: Int.MAX_VALUE) <= 2) {
                        palette.error
                    } else {
                        palette.textSecondary
                    },
                    maxLines = 1,
                )
            }
        }
    }
}

@Composable
private fun SkillCellView(
    cell: SkillCell,
    selected: Boolean,
    onClick: () -> Unit,
    modifier: Modifier = Modifier,
) {
    val palette = loyPalette()
    val tint = typeColor(cell.type)
    Box(
        modifier = modifier
            .height(SkillCellHeightDp.dp)
            .clip(RoundedCornerShape(8.dp))
            .background(
                if (selected) palette.primary.copy(alpha = 0.18f)
                else palette.backgroundSecondary.copy(alpha = 0.78f),
            )
            .border(
                width = if (selected) 1.5.dp else 1.dp,
                color = if (selected) palette.primary else palette.divider,
                shape = RoundedCornerShape(8.dp),
            )
            .clickable(onClick = onClick)
            .padding(horizontal = 4.dp, vertical = 2.dp),
    ) {
        Row(
            modifier = Modifier.fillMaxSize(),
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.spacedBy(4.dp),
        ) {
            Box(modifier = Modifier.size(24.dp)) {
                // 技能真图标（2026-11-03 P1.2）：assets/icons/skills/JN_{拼音}.png（627 张，
                // 由 SkillIcon 单点加载）。旧实现把技能名前两字塞进色块——「小方框里只有名字」
                // 的直接原因；无图时 SkillIcon 自身回退「属性色底 + 首字」。
                SkillIcon(
                    pinyin = SkillAssetMap.getPinyin(cell.name),
                    skillName = cell.name,
                    type = cell.type,
                    size = 24.dp,
                    modifier = Modifier.clip(RoundedCornerShape(6.dp)),
                )
                if (cell.energyCost > 0) {
                    Box(
                        modifier = Modifier
                            .align(Alignment.BottomEnd)
                            .size(12.dp)
                            .clip(RoundedCornerShape(3.dp))
                            .background(palette.surface)
                            .border(1.dp, palette.divider, RoundedCornerShape(3.dp)),
                        contentAlignment = Alignment.Center,
                    ) {
                        Text("${cell.energyCost}", fontSize = 7.sp, color = palette.textSecondary)
                    }
                }
            }
            Column(modifier = Modifier.weight(1f), verticalArrangement = Arrangement.Center) {
                // 主行 = 技能名（+ 威力）；副行 = 伤害/减伤/来源。旧实现主行是伤害数字、
                // 技能名挤在 7.5sp 副行，读起来像调试面板（用户「像 demo」的观感来源）。
                Row(verticalAlignment = Alignment.CenterVertically) {
                    EvidenceDot(cell.evidence, palette)
                    Text(
                        text = cell.name,
                        fontSize = 10.sp,
                        lineHeight = 11.sp,
                        fontWeight = FontWeight.Medium,
                        color = palette.textPrimary,
                        maxLines = 1,
                        overflow = TextOverflow.Ellipsis,
                        modifier = Modifier.weight(1f, fill = false),
                    )
                    if (cell.power > 0) {
                        Spacer(Modifier.width(3.dp))
                        Text(
                            text = stringResource(R.string.overlay_inf_power, cell.power),
                            fontSize = 8.sp,
                            lineHeight = 9.sp,
                            color = tint,
                            maxLines = 1,
                        )
                    }
                }
                Text(
                    text = skillCellSubLine(cell),
                    fontSize = 7.5.sp,
                    lineHeight = 9.sp,
                    color = palette.textTertiary,
                    maxLines = 1,
                    overflow = TextOverflow.Ellipsis,
                )
            }
        }
        MarkerBadge(cell.marker)
    }
}

/**
 * 技能格副行文案（纯展示，单一实现）。
 *
 * 优先级：伤害（典型 + 占比 + 区间）> 减伤 > 变化技效果 > 携带率/来源 > 属性。
 * 空串的情况不会出现——最后兜底属性名，避免格子空一行（L1-019 不留白也不编造）。
 */
@Composable
private fun skillCellSubLine(cell: SkillCell): String {
    cell.damage?.let { d ->
        val range = if (d.min != d.max) "${d.min}~${d.max}%" else "${d.pct}%"
        return stringResource(R.string.overlay_dmg_line, d.typical.toString(), range)
    }
    cell.defense?.let {
        return stringResource(R.string.overlay_def_reduction, (it.reduction * 100).roundToInt())
    }
    cell.statusEffectText?.takeIf { it.isNotBlank() }?.let { return it }
    cell.shareText?.takeIf { it.isNotBlank() }?.let {
        return stringResource(R.string.overlay_share_rate, it)
    }
    return typeLabelRes(cell.type)
}

// ADR-269 第八批：属性词表已收敛到 `OverlayTypeNames.kt`（单一真值），此处不再保留副本。

/**
 * 证据来源点（2026-11-03 P1.2）：技能格「这个面可信吗」的最小可见标识。
 *
 * observed（协议/实观测）= 主色；server（本服统计）= 强调色；prior（先验）= 警告色；
 * learnset（学习面推测）= 三级灰。与 Windows A 的 source 徽标同语义，仅呈现密度不同。
 */
@Composable
private fun EvidenceDot(evidence: SkillEvidence, palette: LoyPalette) {
    val color = when (evidence) {
        SkillEvidence.OBSERVED -> palette.primary
        SkillEvidence.SERVER -> palette.accent
        SkillEvidence.PRIOR -> palette.warning
        SkillEvidence.LEARNSET -> palette.textTertiary
    }
    Box(
        modifier = Modifier
            .padding(end = 3.dp)
            .size(3.dp)
            .clip(CircleShape)
            .background(color),
    )
}

/** 图标式角标（✓ 已确认 / ? 未观测 / ! 威胁 / ↻ 随机 / ＋ 额外）——替文字省空间。 */
@Composable
private fun BoxScope.MarkerBadge(marker: SkillMarker) {
    val palette = loyPalette()
    val (text, color) = when (marker) {
        SkillMarker.CONFIRMED -> "✓" to Tokens.Colors.TraitActive
        // A4：威胁标记用既有属性色令牌（紫），不新增手改 Tokens（生成文件禁止手改）。
        SkillMarker.THREAT -> "!" to Tokens.Type.Phantom
        SkillMarker.RANDOM -> "↻" to Tokens.Colors.TraitActive
        SkillMarker.EXTRA -> "＋" to palette.textTertiary
        SkillMarker.UNKNOWN -> "?" to palette.textTertiary
    }
    Box(
        modifier = Modifier
            .align(Alignment.TopStart)
            .offset(x = (-2).dp, y = (-2).dp)
            .size(12.dp)
            .clip(CircleShape)
            .background(palette.surface)
            .border(1.dp, color.copy(alpha = 0.5f), CircleShape),
        contentAlignment = Alignment.Center,
    ) {
        Text(text, fontSize = 8.sp, lineHeight = 9.sp, color = color, maxLines = 1)
    }
}

@Composable
private fun CtrlCell(
    label: String,
    value: String,
    enabled: Boolean,
    selected: Boolean,
    onClick: () -> Unit,
    modifier: Modifier = Modifier,
) {
    val palette = loyPalette()
    Column(
        modifier = modifier
            .height(SkillCellHeightDp.dp)
            .clip(RoundedCornerShape(8.dp))
            .background(palette.surface.copy(alpha = if (enabled) 0.9f else 0.55f))
            .border(
                width = if (selected) 1.5.dp else 1.dp,
                color = if (selected) palette.textPrimary else palette.divider,
                shape = RoundedCornerShape(8.dp),
            )
            .then(if (enabled) Modifier.clickable(onClick = onClick) else Modifier)
            .padding(horizontal = 4.dp, vertical = 2.dp),
        verticalArrangement = Arrangement.Center,
    ) {
        Text(label, fontSize = 8.sp, color = palette.textTertiary, maxLines = 1)
        Text(
            value,
            fontSize = 9.sp,
            color = if (enabled) palette.textPrimary else palette.textTertiary,
            maxLines = 1,
            overflow = TextOverflow.Ellipsis,
        )
    }
}

/**
 * ADR-269 第八批：随机技属性候选只保留**键**（名称由 [typeLabelRes] 统一解析）。
 *
 * 旧实现自带一套中文名（地面/飞行/幽灵），与 `typeLabel`（土/翼/幽）不一致——
 * 同一属性两个名字，已收敛。
 */
private val ScopeTypeKeys = listOf(
    "fire", "water", "grass", "electric", "ice", "ground", "flying", "ghost",
)

// ── 二级窗（三场景）─────────────────────────────────────────

@Composable
private fun PopoverLayer(
    cell: SkillCell?,
    scopePicker: Boolean,
    randomScope: String?,
    attackerSide: Int,
    defenderName: String,
    variants: SkillVariantsUi?,
    width: androidx.compose.ui.unit.Dp,
    maxHeight: androidx.compose.ui.unit.Dp,
    onMeasured: (Int) -> Unit,
    offsetPx: IntOffset,
    maxX: Int,
    maxY: Int,
    onDrag: (IntOffset) -> Unit,
    onClose: () -> Unit,
    onScope: (String?) -> Unit,
) {
    val palette = loyPalette()
    Column(
        modifier = Modifier
            .width(width)
            .heightIn(max = maxHeight)
            .offset { offsetPx }
            .onGloballyPositioned { onMeasured(it.size.height) }
            .clip(RoundedCornerShape(10.dp))
            .background(palette.surface.copy(alpha = 0.98f))
            .border(1.dp, palette.divider, RoundedCornerShape(10.dp))
            .verticalScroll(rememberScrollState())
            .padding(horizontal = 8.dp, vertical = 5.dp),
        verticalArrangement = Arrangement.spacedBy(3.dp),
    ) {
        // 拖动条（标题行充当把手）+ 关闭
        Row(
            modifier = Modifier
                .fillMaxWidth()
                .pointerInput(maxX, maxY) {
                    detectDragGestures { change, delta ->
                        change.consume()
                        val nx = (offsetPx.x + delta.x.roundToInt()).coerceIn(0, maxX)
                        val ny = (offsetPx.y + delta.y.roundToInt()).coerceIn(0, maxY)
                        onDrag(IntOffset(nx, ny))
                    }
                },
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.spacedBy(4.dp),
        ) {
            Text("⠿", fontSize = 10.sp, color = palette.textTertiary)
            Text(
                text = if (scopePicker) stringResource(R.string.overlay_inf_random_scope)
                else cell?.name ?: stringResource(R.string.overlay_inf_candidates_reshuffled),
                fontSize = 11.sp,
                fontWeight = FontWeight.Bold,
                color = palette.textPrimary,
                maxLines = 1,
                overflow = TextOverflow.Ellipsis,
                modifier = Modifier.weight(1f),
            )
            Text(
                text = if (attackerSide == 0) stringResource(R.string.overlay_inf_my_hit, defenderName)
                else stringResource(R.string.overlay_inf_enemy_cand_hit, defenderName),
                fontSize = 8.sp,
                color = palette.textTertiary,
                maxLines = 1,
            )
            Text(
                text = "✕",
                fontSize = 13.sp,
                color = palette.textTertiary,
                modifier = Modifier
                    .clip(RoundedCornerShape(4.dp))
                    .clickable(onClick = onClose)
                    .padding(horizontal = 3.dp),
            )
        }

        if (scopePicker) {
            Row(
                modifier = Modifier.fillMaxWidth(),
                horizontalArrangement = Arrangement.spacedBy(4.dp),
            ) {
                ScopeChip(stringResource(R.string.overlay_inf_any), randomScope == null) { onScope(null) }
                ScopeTypeKeys.forEach { key ->
                    ScopeChip(typeLabelRes(key), randomScope == key) { onScope(key) }
                }
            }
            Text(
                stringResource(R.string.overlay_inf_random_hint),
                fontSize = 8.sp,
                color = palette.textTertiary,
                maxLines = 2,
            )
            return@Column
        }
        if (cell == null) {
            Text(stringResource(R.string.overlay_inf_repick), fontSize = 9.sp, color = palette.textSecondary)
            return@Column
        }
        if (cell.category == "status") {
            Text(
                stringResource(
                    R.string.overlay_inf_status_skill,
                    cell.statusEffectText ?: stringResource(R.string.overlay_inf_status_default),
                ),
                fontSize = 9.sp,
                color = palette.textSecondary,
            )
            return@Column
        }
        Row(
            modifier = Modifier.fillMaxWidth(),
            horizontalArrangement = Arrangement.spacedBy(8.dp),
        ) {
            ScenarioColumn(
                title = stringResource(R.string.overlay_inf_sc_normal),
                main = variants?.normal?.let { "${it.damage}" }
                    ?: cell.damage?.let { "${it.typical}" } ?: "…",
                sub = variants?.normal?.let {
                    "${it.hpPercent.roundToInt()}% · ${it.min.roundToInt()}~${it.max.roundToInt()}%"
                } ?: cell.damage?.let { "${it.pct}% · ${it.min}~${it.max}" } ?: "",
                modifier = Modifier.weight(1f),
            )
            ScenarioColumn(
                title = stringResource(R.string.overlay_inf_sc_defense),
                main = variants?.afterDefense?.firstOrNull()?.let { "${it.damage}" } ?: "—",
                sub = variants?.afterDefense?.take(2)?.joinToString(" · ") {
                    "${it.name} −${(it.reduction * 100).roundToInt()}%→${it.damage}"
                } ?: if (variants == null) stringResource(R.string.overlay_inf_calculating)
                else stringResource(R.string.overlay_inf_no_def_candidate),
                modifier = Modifier.weight(1.4f),
            )
            ScenarioColumn(
                title = stringResource(R.string.overlay_inf_sc_counter),
                main = variants?.counter?.let { "${it.damage}" }
                    ?: if (variants == null) "…" else "—",
                sub = when {
                    variants?.counter != null -> stringResource(R.string.overlay_inf_use_as_counter)
                    variants == null -> stringResource(R.string.overlay_inf_calculating)
                    else -> stringResource(R.string.overlay_inf_not_counter)
                },
                modifier = Modifier.weight(1f),
            )
        }
        Text(
            text = stringResource(
                R.string.overlay_inf_scope_note,
                variants?.rangeSource?.let {
                    if (it == "none") stringResource(R.string.overlay_inf_range_known) else it
                } ?: "—",
            ),
            fontSize = 8.sp,
            color = palette.textTertiary,
            maxLines = 1,
            overflow = TextOverflow.Ellipsis,
        )
    }
}

@Composable
private fun ScenarioColumn(
    title: String,
    main: String,
    sub: String,
    modifier: Modifier = Modifier,
) {
    val palette = loyPalette()
    Column(modifier = modifier) {
        Text(title, fontSize = 8.sp, color = palette.textTertiary, maxLines = 1)
        Text(
            main,
            fontSize = 15.sp,
            fontWeight = FontWeight.Medium,
            color = palette.textPrimary,
            maxLines = 1,
        )
        Text(
            sub,
            fontSize = 8.sp,
            color = palette.textSecondary,
            maxLines = 2,
            overflow = TextOverflow.Ellipsis,
        )
    }
}

@Composable
private fun ScopeChip(label: String, selected: Boolean, onClick: () -> Unit) {
    val palette = loyPalette()
    Text(
        text = label,
        fontSize = 9.sp,
        color = if (selected) palette.surface else palette.textSecondary,
        modifier = Modifier
            .clip(RoundedCornerShape(6.dp))
            .background(if (selected) palette.textPrimary else palette.backgroundSecondary)
            .border(1.dp, palette.divider, RoundedCornerShape(6.dp))
            .clickable(onClick = onClick)
            .padding(horizontal = 6.dp, vertical = 2.dp),
    )
}
