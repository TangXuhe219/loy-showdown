package com.loyshowdown.feature.battleui

import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.IntrinsicSize
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxHeight
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.filled.CheckCircle
import androidx.compose.material.icons.filled.Close
import androidx.compose.material.icons.filled.Info
import androidx.compose.material.icons.filled.SmartToy
import androidx.compose.material3.Button
import androidx.compose.material3.ButtonDefaults
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.alpha
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import com.loyshowdown.core.ui.components.PetHeadImage
import com.loyshowdown.core.ui.components.TypeIcon
import com.loyshowdown.core.ui.theme.LoyThemeColors
import com.loyshowdown.core.ui.theme.Tokens

/** 首发确认槽位中性数据（页面侧映射自各模式 VM；组件不感知具体数据源 —— ADR-053 AD-4）。 */
data class ReadySlotPet(
    val key: String,
    val name: String,
    val types: List<String>,
    /** 形态显示名（如「雪山附近的样子」）：同名多形态（4×卡瓦重）的形态级展示身份
     *  （CORR-RECOG-003）；null/空 = 默认形态或来源无形态，不渲染形态行。 */
    val formName: String? = null,
    /** false = 不可选为首发（如 AI 重连链路中的阵亡槽）。 */
    val enabled: Boolean = true,
)

/**
 * 首发确认整页（人人匹配 UI 集 · 三模式共用；ADR-053 AD-4 / B3）。
 *
 * 对齐 Web `BattleReadyStage.tsx`（B3 已完成的基准实现）：
 * - 结构：顶栏（退出✕ / 我方名框 / 分段占位×2 / 倒计时 / 敌方名框〔AI 加机器人标识〕/ 房间码胶囊）
 *   → extraTop 插槽（AI 难度一次性选择）→ 主体（竖屏双方并排 + 中央详情在下 / 横屏三栏）
 *   → 状态行 → 底部操作栏（朝向切换 + 确认首发药丸钮）
 * - **无页级标题**（调用方不得再包标题顶栏）；倒计时 <10s 转警告色；已确认槽位锁定
 * - 敌方 6 槽仅 name/type/form_name（防作弊口径；form_name 在 PetPreviewSpec 契约白名单内，
 *   多形态同名按槽可区分，CORR-RECOG-003）；我方槽 ⓘ 接入 [detailContent] 中央详情
 * - 横竖屏状态组件内置（rememberSaveable），与 Web `useBattleLayoutMode` 同语义
 *
 * ✅ 符合 L1-003（UI 仅渲染）、L1-016、L2-011（三模式复用不复制）、L2-018（令牌消费）、ADR-053
 */
@Composable
fun BattleReadyStage(
    myPets: List<ReadySlotPet>,
    enemyPets: List<ReadySlotPet>,
    selectedIndex: Int,
    onSelectIndex: (Int) -> Unit,
    myConfirmed: Boolean,
    enemyConfirmed: Boolean,
    myPlayerName: String,
    enemyPlayerName: String,
    onExit: () -> Unit,
    onConfirm: () -> Unit,
    modifier: Modifier = Modifier,
    isAiOpponent: Boolean = false,
    countdownSeconds: Int? = null,
    roomId: String? = null,
    confirmDisabled: Boolean = false,
    statusText: String? = null,
    detailContent: (@Composable () -> Unit)? = null,
    extraTop: (@Composable () -> Unit)? = null,
    onShowDetail: ((Int) -> Unit)? = null,
    slotCount: Int = 6,
) {
    var landscape by rememberSaveable { mutableStateOf(false) }
    val myColor = LoyThemeColors.Primary
    val enemyColor = Tokens.BattleState.Negative

    Column(
        modifier = modifier
            .fillMaxWidth()
            .verticalScroll(rememberScrollState())
            .padding(Tokens.Spacing.Md),
    ) {
        // ── 顶栏（横屏单行 / 竖屏两行；元素集相同） ──
        Column(
            modifier = Modifier
                .fillMaxWidth()
                .border(1.dp, LoyThemeColors.Divider, RoundedCornerShape(Tokens.Radius.Md))
                .padding(Tokens.Spacing.Sm),
        ) {
            Row(
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.spacedBy(Tokens.Spacing.Sm),
                modifier = Modifier.fillMaxWidth(),
            ) {
                if (landscape) ReadyExitButton(onExit = onExit)
                ReadyNameBox(
                    name = myPlayerName,
                    confirmed = myConfirmed,
                    isEnemy = false,
                    color = myColor,
                    modifier = Modifier.weight(1f),
                )
                if (countdownSeconds != null && countdownSeconds >= 0) {
                    ReadyCountdownBox(seconds = countdownSeconds)
                }
            }
            Spacer(Modifier.height(Tokens.Spacing.Sm))
            Row(
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.spacedBy(Tokens.Spacing.Sm),
                modifier = Modifier.fillMaxWidth(),
            ) {
                ReadyNameBox(
                    name = enemyPlayerName,
                    confirmed = enemyConfirmed,
                    isEnemy = true,
                    isAi = isAiOpponent,
                    color = enemyColor,
                    modifier = Modifier.weight(1f),
                )
                if (roomId != null) {
                    ReadyRoomChip(roomId = roomId)
                }
                if (!landscape) {
                    Spacer(Modifier.weight(1f))
                    ReadyExitButton(onExit = onExit)
                }
            }
            // 分段占位 ×2（参考端 _RankSegmentBox：无数据绑定灰底占位）
            Spacer(Modifier.height(Tokens.Spacing.Xs))
            Row(horizontalArrangement = Arrangement.spacedBy(Tokens.Spacing.Xs)) {
                repeat(2) {
                    Surface(
                        shape = RoundedCornerShape(Tokens.Radius.Md),
                        color = LoyThemeColors.TextPrimary.copy(alpha = 0.06f),
                        modifier = Modifier.weight(1f),
                    ) {
                        Text(
                            text = stringResource(R.string.online_battle_ready_rank_segment),
                            fontSize = Tokens.Text.CaptionSecondarySize,
                            color = LoyThemeColors.TextPrimary.copy(alpha = 0.4f),
                            textAlign = androidx.compose.ui.text.style.TextAlign.Center,
                            modifier = Modifier
                                .fillMaxWidth()
                                .padding(vertical = Tokens.Spacing.Micro),
                        )
                    }
                }
            }
        }

        // ── 附加行（AI 难度一次性选择等；页面侧插槽） ──
        extraTop?.let {
            Spacer(Modifier.height(Tokens.Spacing.Sm))
            it()
        }

        Spacer(Modifier.height(Tokens.Spacing.Sm))

        // ── 主体：横屏三栏（我方 / 中央详情 / 敌方）；竖屏两行（双方并排 → 中央详情） ──
        if (landscape) {
            Row(
                modifier = Modifier
                    .fillMaxWidth()
                    .height(IntrinsicSize.Min),
                horizontalArrangement = Arrangement.spacedBy(Tokens.Spacing.Sm),
            ) {
                Box(Modifier.weight(2f)) {
                    ReadyTeamList(
                        pets = myPets, slotCount = slotCount, sideColor = myColor, isMySide = true,
                        selectedIndex = selectedIndex,
                        onSelect = if (myConfirmed) null else onSelectIndex,
                        onShowDetail = onShowDetail,
                    )
                }
                VerticalDivider()
                Box(Modifier.weight(3f)) { CenterInfoArea(detailContent = detailContent) }
                VerticalDivider()
                Box(Modifier.weight(2f)) {
                    ReadyTeamList(pets = enemyPets, slotCount = slotCount, sideColor = enemyColor, isMySide = false)
                }
            }
        } else {
            Row(
                modifier = Modifier.fillMaxWidth(),
                horizontalArrangement = Arrangement.spacedBy(Tokens.Spacing.Sm),
            ) {
                Box(Modifier.weight(1f)) {
                    ReadyTeamList(
                        pets = myPets, slotCount = slotCount, sideColor = myColor, isMySide = true,
                        selectedIndex = selectedIndex,
                        onSelect = if (myConfirmed) null else onSelectIndex,
                        onShowDetail = onShowDetail,
                    )
                }
                VerticalDivider()
                Box(Modifier.weight(1f)) {
                    ReadyTeamList(pets = enemyPets, slotCount = slotCount, sideColor = enemyColor, isMySide = false)
                }
            }
            Spacer(Modifier.height(Tokens.Spacing.Sm))
            CenterInfoArea(detailContent = detailContent)
        }

        // ── 状态行（四态文案，页面侧提供） ──
        if (statusText != null) {
            Spacer(Modifier.height(Tokens.Spacing.Sm))
            Text(
                text = statusText,
                fontSize = Tokens.Text.BodySize,
                fontWeight = FontWeight.SemiBold,
                color = LoyThemeColors.TextPrimary,
                textAlign = androidx.compose.ui.text.style.TextAlign.Center,
                modifier = Modifier.fillMaxWidth(),
            )
        }

        // ── 底部操作栏：朝向切换 + 确认首发 ──
        Spacer(Modifier.height(Tokens.Spacing.Sm))
        Row(
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.spacedBy(Tokens.Spacing.Sm),
            modifier = Modifier
                .fillMaxWidth()
                .border(1.dp, LoyThemeColors.Divider, RoundedCornerShape(Tokens.Radius.Md))
                .padding(Tokens.Spacing.Sm),
        ) {
            OutlinedButton(
                onClick = { landscape = !landscape },
                shape = RoundedCornerShape(Tokens.Radius.Md),
                border = BorderStroke(1.dp, LoyThemeColors.DividerStrong),
                colors = ButtonDefaults.outlinedButtonColors(
                    containerColor = LoyThemeColors.Surface,
                    contentColor = LoyThemeColors.TextPrimary,
                ),
            ) {
                Text(
                    text = stringResource(
                        if (landscape) R.string.ready_toggle_portrait else R.string.ready_toggle_landscape,
                    ),
                    fontSize = Tokens.Text.BodySmallSize,
                )
            }
            val confirmEnabled = !myConfirmed && !confirmDisabled && myPets.isNotEmpty()
            Button(
                onClick = onConfirm,
                enabled = confirmEnabled,
                shape = RoundedCornerShape(Tokens.Radius.Pill),
                colors = ButtonDefaults.buttonColors(
                    containerColor = LoyThemeColors.Primary,
                    contentColor = Color.White,
                    disabledContainerColor = LoyThemeColors.Primary.copy(alpha = 0.5f),
                    disabledContentColor = Color.White,
                ),
                modifier = Modifier
                    .weight(1f)
                    .height(48.dp),
            ) {
                Text(
                    text = if (myConfirmed) {
                        stringResource(R.string.ready_confirmed_waiting)
                    } else {
                        stringResource(
                            R.string.online_battle_ready_confirm_position,
                            if (myPets.isEmpty()) 0 else selectedIndex + 1,
                        )
                    },
                    fontSize = 15.sp,
                    fontWeight = FontWeight.SemiBold,
                )
            }
        }
    }
}

/** 退出 ✕ 图标钮（顶栏内；AD-4 整页自持退出，页面级标题栏不再渲染）。 */
@Composable
private fun ReadyExitButton(onExit: () -> Unit) {
    IconButton(onClick = onExit, modifier = Modifier.size(28.dp)) {
        Icon(
            Icons.Default.Close,
            contentDescription = stringResource(R.string.online_ready_exit),
            tint = LoyThemeColors.TextSecondary,
            modifier = Modifier.size(18.dp),
        )
    }
}

/** 玩家名框（阵营色浅底 10%/30% + 名 + 确认绿勾；AI 加机器人标识；对齐 Web NameBox）。 */
@Composable
private fun ReadyNameBox(
    name: String,
    confirmed: Boolean,
    isEnemy: Boolean,
    color: Color,
    modifier: Modifier = Modifier,
    isAi: Boolean = false,
) {
    Surface(
        shape = RoundedCornerShape(Tokens.Radius.Md),
        color = color.copy(alpha = 0.10f),
        border = BorderStroke(1.dp, color.copy(alpha = 0.30f)),
        modifier = modifier,
    ) {
        Row(
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.spacedBy(Tokens.Spacing.Xs),
            modifier = Modifier.padding(horizontal = Tokens.Spacing.Sm, vertical = 5.dp),
        ) {
            Text(
                text = name,
                fontSize = Tokens.Text.CaptionSize,
                fontWeight = FontWeight.Bold,
                color = LoyThemeColors.TextPrimary,
                maxLines = 1,
                overflow = TextOverflow.Ellipsis,
                modifier = Modifier.weight(1f, fill = false),
            )
            if (isAi) {
                Icon(Icons.Default.SmartToy, contentDescription = null, tint = color, modifier = Modifier.size(12.dp))
            }
            if (confirmed) {
                Icon(
                    Icons.Default.CheckCircle,
                    contentDescription = null,
                    tint = LoyThemeColors.Success,
                    modifier = Modifier.size(14.dp),
                )
            }
        }
    }
}

/** 倒计时框（标签 + Ns；<10s 转警告色；对齐 Web CountdownBox）。 */
@Composable
private fun ReadyCountdownBox(seconds: Int) {
    val warn = seconds < 10
    val color = if (warn) Tokens.BattleState.Danger else LoyThemeColors.Primary
    Surface(
        shape = RoundedCornerShape(Tokens.Radius.Md),
        color = color.copy(alpha = 0.10f),
        border = BorderStroke(1.dp, color.copy(alpha = 0.30f)),
    ) {
        Row(
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.spacedBy(Tokens.Spacing.Xs),
            modifier = Modifier.padding(horizontal = Tokens.Spacing.Md, vertical = 4.dp),
        ) {
            Text(
                text = stringResource(R.string.online_battle_ready_countdown_label),
                fontSize = Tokens.Text.TinySize,
                color = LoyThemeColors.TextSecondary,
            )
            Text(
                text = "${seconds}s",
                fontSize = Tokens.Text.TitleLargeSize,
                fontWeight = FontWeight.Bold,
                color = color,
            )
        }
    }
}

/** 房间码胶囊（仅房间模式；对齐 Web room chip）。 */
@Composable
private fun ReadyRoomChip(roomId: String) {
    Surface(
        shape = RoundedCornerShape(Tokens.Radius.Md),
        color = LoyThemeColors.PrimarySoft,
    ) {
        Text(
            text = stringResource(R.string.online_ready_room_chip, roomId),
            fontSize = Tokens.Text.TinySize,
            fontWeight = FontWeight.Bold,
            color = LoyThemeColors.Primary,
            modifier = Modifier.padding(horizontal = Tokens.Spacing.Sm, vertical = 4.dp),
        )
    }
}

/** 单侧阵容列表（固定 slotCount 行，不足补「未知精灵」占位；我方带 ⓘ 详情入口与选择态）。 */
@Composable
private fun ReadyTeamList(
    pets: List<ReadySlotPet>,
    slotCount: Int,
    sideColor: Color,
    isMySide: Boolean,
    modifier: Modifier = Modifier,
    selectedIndex: Int = -1,
    onSelect: ((Int) -> Unit)? = null,
    onShowDetail: ((Int) -> Unit)? = null,
) {
    Column(modifier = modifier.fillMaxWidth(), verticalArrangement = Arrangement.spacedBy(Tokens.Spacing.Chip)) {
        repeat(slotCount) { i ->
            val pet = pets.getOrNull(i)
            val selected = isMySide && selectedIndex == i
            val selectable = isMySide && onSelect != null && pet != null && pet.enabled
            Row(
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.spacedBy(Tokens.Spacing.Chip),
                modifier = Modifier
                    .fillMaxWidth()
                    .height(42.dp)
                    .clip(RoundedCornerShape(Tokens.Radius.Md))
                    .background(if (selected) sideColor else LoyThemeColors.Surface)
                    .border(
                        if (selected) 2.dp else 1.dp,
                        if (selected) sideColor else LoyThemeColors.Divider,
                        RoundedCornerShape(Tokens.Radius.Md),
                    )
                    .then(
                        if (selectable) {
                            Modifier.clickable { onSelect(i) }
                        } else {
                            Modifier
                        },
                    )
                    .padding(horizontal = Tokens.Spacing.Sm, vertical = Tokens.Spacing.Xs)
                    .then(if (pet != null && !pet.enabled) Modifier.alpha(0.5f) else Modifier),
            ) {
                // 槽位头像（2026-10-30 槽位卡升级，对齐 Web ReadySlot 加 PetAvatar）：
                // PetHeadImage 按 (名, 形态) 查本地三维资产映射（head_big→head→立绘→爪子兜底），
                // 形态缺席回落名字级（与 Android 各卡口径一致）。
                if (pet != null) {
                    PetHeadImage(petName = pet.name, formName = pet.formName?.takeIf { it.isNotBlank() }, size = 30.dp)
                }
                // 形态级呈现（CORR-RECOG-003）：变体形态名随槽显示——多形态同名（4×卡瓦重）
                // 按槽可区分；默认形态（formName 空）不加行，布局与旧版一致。
                val formLabel = pet?.formName?.takeIf { it.isNotBlank() }
                Column(modifier = Modifier.weight(1f)) {
                    Text(
                        text = pet?.name ?: stringResource(R.string.ready_unknown_pet),
                        fontSize = 13.sp,
                        fontWeight = if (selected) FontWeight.Bold else FontWeight.Medium,
                        color = when {
                            selected -> Color.White
                            pet != null -> sideColor
                            else -> LoyThemeColors.TextTertiary
                        },
                        maxLines = 1,
                        overflow = TextOverflow.Ellipsis,
                    )
                    if (formLabel != null) {
                        Text(
                            text = formLabel,
                            fontSize = 10.sp,
                            fontWeight = FontWeight.Normal,
                            color = if (selected) Color.White.copy(alpha = 0.75f) else LoyThemeColors.TextTertiary,
                            maxLines = 1,
                            overflow = TextOverflow.Ellipsis,
                        )
                    }
                }
                pet?.types?.take(2)?.forEach { t ->
                    TypeIcon(type = t, zhName = Tokens.Type.zhNames[t] ?: t, size = 14.dp)
                }
                if (isMySide && pet != null && onShowDetail != null) {
                    // ⓘ 详情入口：仅我方真实槽位（敌方防作弊不提供）。
                    IconButton(
                        onClick = { onShowDetail(i) },
                        modifier = Modifier.size(22.dp),
                    ) {
                        Icon(
                            Icons.Default.Info,
                            contentDescription = stringResource(R.string.online_battle_ready_pet_detail),
                            tint = if (selected) Color.White else LoyThemeColors.TextSecondary,
                            modifier = Modifier.size(14.dp),
                        )
                    }
                }
            }
        }
    }
}

/** 中央信息区（空态提示 / 页面提供的详情内容；对齐 Web CenterInfoArea）。 */
@Composable
private fun CenterInfoArea(detailContent: (@Composable () -> Unit)?) {
    if (detailContent != null) {
        detailContent()
    } else {
        Surface(
            shape = RoundedCornerShape(Tokens.Radius.Ctrl),
            color = LoyThemeColors.TextPrimary.copy(alpha = 0.05f),
            border = BorderStroke(1.dp, LoyThemeColors.Divider),
            modifier = Modifier.fillMaxWidth(),
        ) {
            Text(
                text = stringResource(R.string.ready_info_hint),
                fontSize = Tokens.Text.CaptionSize,
                color = LoyThemeColors.TextSecondary,
                textAlign = androidx.compose.ui.text.style.TextAlign.Center,
                modifier = Modifier.padding(Tokens.Spacing.Xl),
            )
        }
    }
}

/** 列间分隔线（对齐参考端 VerticalDivider indent 8）。 */
@Composable
private fun VerticalDivider() {
    Box(
        Modifier
            .width(1.dp)
            .fillMaxHeight()
            .background(LoyThemeColors.Divider)
            .padding(vertical = Tokens.Spacing.Sm),
    )
}
