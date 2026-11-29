package com.loyshowdown.feature.tools.ui.components

import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.filled.Close
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.draw.shadow
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.semantics.testTag
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.platform.LocalConfiguration
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import com.loyshowdown.core.data.model.PetForm
import com.loyshowdown.core.data.model.SpeedBonus
import com.loyshowdown.core.data.model.SpeedLocation
import com.loyshowdown.core.data.model.SpeedNatureLevel
import com.loyshowdown.core.ui.components.PetSpriteImage
import com.loyshowdown.core.ui.theme.LoyThemeColors
import com.loyshowdown.core.ui.theme.Tokens
import com.loyshowdown.feature.tools.R

/**
 * 速度线定位浮窗（搜索提交后弹出，对齐 Web `src/components/speedCompare/SpeedPositionPanel.tsx`）。
 *
 * 职责边界（2026-09-13 用户确认口径）：
 * - 浮窗只承担「配置调整 + 定位摘要 + 对比入口」；速度线的完整视觉呈现由页面承担
 *   （色阶条 / 区间列表 / 同速分组 / 精灵瓦片均在 SpeedRankingScreen 上），浮窗内不再重复画速度轴；
 * - 定位摘要 = 「前 N%」百分位徽标（比名次更直观，主色淡底）+ 满速线名次文本（辅助细节）；
 * - 浮窗内可调性格三档（加速 / 中性 / 减速，默认加速）、速度个体（0/7/8/9/10，默认 10，
 *   0 = 未加个体）与速度加成（固定值与百分比两个独立输入组 + 步进按钮，默认均为 0），
 *   调整后推演速度值与定位摘要实时刷新（速度变化 → 页面标记行自动滚动定位，无需定位按钮）；
 * - 命中多形态时在浮窗内用瓦片行切换（切换后档位重置为默认）；
 * - 右下角「和单精灵对比」按钮进入两两对比弹窗（当前配置作为 A 侧）。
 *
 * 形态/档位/速度值全部由调用方传入（[SpeedRankingViewModel.PositionState]），
 * 组件只上报交互（L1-003：UI 零业务；L1-018：数值恒由 Rust Core 计算）。
 *
 * 视觉形态对齐队伍编辑页技能详情浮窗（`TeamSkillDetailOverlay`）：无遮罩、圆角卡片 +
 * 主色淡描边 + 轻阴影，由调用方以 `modifier` 定位（本组件不自带 Dialog/遮罩）。
 *
 * ✅ 符合 L1-003（UI 零业务）、L1-007（令牌消费）、L2-008（独立组件文件）
 */
@Composable
fun SpeedPositionPanel(
    matches: List<PetForm>,
    index: Int,
    natureLevel: SpeedNatureLevel,
    ivUserView: Int,
    bonus: SpeedBonus,
    speed: Int,
    fullSpeed: Int,
    location: SpeedLocation,
    onSelectForm: (Int) -> Unit,
    onNatureChange: (SpeedNatureLevel) -> Unit,
    onIvChange: (Int) -> Unit,
    onBonusChange: (SpeedBonus) -> Unit,
    onCompare: () -> Unit,
    /** 点击头部立绘 → 进图鉴（ADR-314 D2：图鉴唯一入口；带形态 = 该路由参数即 form_uid）。 */
    onOpenDetail: (PetForm) -> Unit,
    onClose: () -> Unit,
    modifier: Modifier = Modifier,
) {
    val form = matches.getOrNull(index) ?: return
    val shape = RoundedCornerShape(Tokens.Radius.Lg)
    // B25 · ADR-238：面板最大高按屏高比例（原固定 520.dp 在小屏可能连同底部按钮顶出屏幕）
    val config = LocalConfiguration.current
    val panelMaxHeight = (config.screenHeightDp * 0.6f).dp
    Surface(
        modifier = modifier
            .shadow(elevation = Tokens.Shadows.MdBlur, shape = shape, clip = false)
            .semantics { testTag = "speed_position_panel" },
        shape = shape,
        color = MaterialTheme.colorScheme.surface,
        border = BorderStroke(1.dp, LoyThemeColors.Primary.copy(alpha = 0.3f)),
    ) {
        Column(
            modifier = Modifier
                .padding(Tokens.Spacing.Md)
                .heightIn(max = panelMaxHeight)
                .verticalScroll(rememberScrollState()),
            verticalArrangement = Arrangement.spacedBy(Tokens.Spacing.Sm),
        ) {
            PositionHeader(
                form = form,
                speed = speed,
                fullSpeed = fullSpeed,
                simulated = bonus.flat != 0 || bonus.percent != 0,
                onOpenDetail = { onOpenDetail(form) },
                onClose = onClose,
            )

            // 形态瓦片行（同一搜索词命中多个形态时供切换；单个命中不显示）
            if (matches.size > 1) {
                FormTiles(matches = matches, activeIndex = index, onSelect = onSelectForm)
            }

            // 定位摘要：「前 N%」百分位（比名次更直观）+ 满速线名次（辅助细节）
            PositionSummary(location = location)

            SpeedConfigSelector(
                natureLevel = natureLevel,
                ivUserView = ivUserView,
                onNatureChange = onNatureChange,
                onIvChange = onIvChange,
                testIdPrefix = "position",
            )

            // 速度加成输入（固定值 / 百分比两组独立输入 + 步进按钮；置于性格 + 个体之外，属用户推演参数）
            SpeedBonusInput(
                bonus = bonus,
                onBonusChange = onBonusChange,
                testIdPrefix = "position",
            )

            // 两两对比入口（A 侧带当前配置）
            Row(modifier = Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.End) {
                Surface(
                    onClick = onCompare,
                    shape = RoundedCornerShape(Tokens.Radius.Md),
                    color = LoyThemeColors.Primary,
                    modifier = Modifier.semantics { testTag = "speed_position_compare" },
                ) {
                    Text(
                        text = stringResource(R.string.speed_compare_open),
                        fontSize = Tokens.Text.BodySecondarySize,
                        fontWeight = FontWeight.W600,
                        color = LoyThemeColors.Surface,
                        modifier = Modifier.padding(horizontal = Tokens.Spacing.Xl, vertical = Tokens.Spacing.Sm),
                    )
                }
            }
        }
    }
}

/**
 * 头部：立绘（= 图鉴入口，ADR-314 D2）+ 名称 / 满速 + 当前速度 + 关闭。
 *
 * @param simulated 是否已叠加速度加成（加成非 0）→ 标签由「配置速度」切为「推演速度」，提示该值含推演加成
 * @param onOpenDetail 点击立绘进图鉴（精灵名文本不可点：同一行不出现两个可点语义）
 */
@Composable
private fun PositionHeader(
    form: PetForm,
    speed: Int,
    fullSpeed: Int,
    simulated: Boolean,
    onOpenDetail: () -> Unit,
    onClose: () -> Unit,
) {
    // 立在 composable 作用域取文案：`semantics {}` / `onClickLabel` 都是非 @Composable lambda，不能内联 stringResource
    val openDetailLabel = stringResource(R.string.speed_position_open_detail)
    Row(
        modifier = Modifier.fillMaxWidth(),
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(Tokens.Spacing.Sm),
    ) {
        Box(
            modifier = Modifier
                .size(44.dp)
                .clip(RoundedCornerShape(Tokens.Radius.Md))
                .clickable(onClickLabel = openDetailLabel, onClick = onOpenDetail)
                .semantics {
                    testTag = "speed_position_open_detail"
                    contentDescription = openDetailLabel
                },
        ) {
            PetSpriteImage(
                pinyin = form.spritePinyin,
                petName = form.petName,
                type = form.primaryType,
                size = 44.dp,
            )
        }
        Column(modifier = Modifier.weight(1f)) {
            Text(
                text = formLabel(form),
                fontSize = Tokens.Text.TitleTabSize,
                fontWeight = FontWeight.W600,
                color = LoyThemeColors.TextPrimary,
                maxLines = 1,
                overflow = TextOverflow.Ellipsis,
            )
            Text(
                text = stringResource(R.string.speed_compare_full_speed, fullSpeed),
                fontSize = Tokens.Text.CaptionSecondarySize,
                color = LoyThemeColors.TextTertiary,
            )
        }
        Column(horizontalAlignment = Alignment.End) {
            Text(
                text = speed.toString(),
                fontSize = Tokens.Text.H2Size,
                fontWeight = FontWeight.Bold,
                color = LoyThemeColors.Primary,
            )
            Text(
                text = stringResource(
                    if (simulated) {
                        R.string.speed_compare_simulated_speed
                    } else {
                        R.string.speed_compare_configured_speed
                    },
                ),
                fontSize = Tokens.Text.TinySize,
                color = LoyThemeColors.TextTertiary,
            )
        }
        IconButton(
            onClick = onClose,
            modifier = Modifier.semantics { testTag = "speed_position_close" },
        ) {
            Icon(
                imageVector = Icons.Filled.Close,
                contentDescription = stringResource(R.string.speed_compare_close),
                tint = LoyThemeColors.TextSecondary,
                modifier = Modifier.size(18.dp),
            )
        }
    }
}

/** 形态瓦片行（横向滚动；选中 = 主色描边 + 主色淡底）。 */
@Composable
private fun FormTiles(
    matches: List<PetForm>,
    activeIndex: Int,
    onSelect: (Int) -> Unit,
) {
    Row(
        modifier = Modifier
            .fillMaxWidth()
            .horizontalScroll(rememberScrollState()),
        horizontalArrangement = Arrangement.spacedBy(Tokens.Spacing.Xs),
    ) {
        matches.forEachIndexed { i, form ->
            val selected = i == activeIndex
            Column(
                modifier = Modifier
                    .width(56.dp)
                    .clip(RoundedCornerShape(Tokens.Radius.Md))
                    .background(
                        if (selected) LoyThemeColors.PrimarySoft else Color.Transparent,
                    )
                    .border(
                        border = BorderStroke(
                            1.dp,
                            if (selected) LoyThemeColors.Primary else Color.Transparent,
                        ),
                        shape = RoundedCornerShape(Tokens.Radius.Md),
                    )
                    .clickable { onSelect(i) }
                    .padding(horizontal = Tokens.Spacing.Chip, vertical = Tokens.Spacing.Xs),
                horizontalAlignment = Alignment.CenterHorizontally,
                verticalArrangement = Arrangement.spacedBy(Tokens.Spacing.Chip),
            ) {
                Box(
                    modifier = Modifier
                        .size(36.dp)
                        .clip(RoundedCornerShape(Tokens.Radius.Md)),
                ) {
                    PetSpriteImage(
                        pinyin = form.spritePinyin,
                        petName = form.petName,
                        type = form.primaryType,
                        size = 36.dp,
                    )
                }
                Text(
                    text = form.formName.ifBlank { form.petName },
                    fontSize = Tokens.Text.TinySize,
                    color = if (selected) LoyThemeColors.Primary else LoyThemeColors.TextSecondary,
                    maxLines = 1,
                    overflow = TextOverflow.Ellipsis,
                )
            }
        }
    }
}

/** 定位摘要：「前 N%」百分位徽标（主色淡底，更直观）+ 满速线名次（辅助细节）。 */
@Composable
private fun PositionSummary(location: SpeedLocation) {
    // percentile = 已超越的形态占比（越高越快）→ 「前 N%」= 100 - percentile（至少保留「前 1%」）
    val topPercent = maxOf(1, 100 - location.percentile)
    Row(
        modifier = Modifier.fillMaxWidth(),
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.SpaceBetween,
    ) {
        Text(
            text = stringResource(R.string.speed_compare_top_percent_format, topPercent),
            fontSize = Tokens.Text.BodySecondarySize,
            fontWeight = FontWeight.W600,
            color = LoyThemeColors.Primary,
            modifier = Modifier
                .clip(RoundedCornerShape(Tokens.Radius.Md))
                .background(LoyThemeColors.PrimarySoft)
                .padding(horizontal = Tokens.Spacing.Md, vertical = Tokens.Spacing.Chip)
                .semantics { testTag = "speed_position_top_percent" },
        )
        Text(
            text = stringResource(R.string.speed_compare_rank_format, location.rank, location.total),
            fontSize = Tokens.Text.CaptionSecondarySize,
            color = LoyThemeColors.TextTertiary,
            modifier = Modifier.semantics { testTag = "speed_position_rank" },
        )
    }
}

/** 形态展示名：有形态名时「精灵名 · 形态名」，否则仅精灵名（对齐 Web formLabel）。 */
internal fun formLabel(form: PetForm): String =
    if (form.formName.isBlank()) form.petName else "${form.petName} · ${form.formName}"
