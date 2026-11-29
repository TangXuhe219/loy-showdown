package com.loyshowdown.feature.tools.ui.components

import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.semantics.testTag
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.compose.ui.window.Dialog
import androidx.compose.ui.window.DialogProperties
import com.loyshowdown.core.data.model.PetForm
import com.loyshowdown.core.data.model.SpeedBonus
import com.loyshowdown.core.data.model.SpeedCompareResult
import com.loyshowdown.core.data.model.SpeedNatureLevel
import com.loyshowdown.core.ui.components.PetSpriteImage
import com.loyshowdown.core.ui.theme.LoyThemeColors
import com.loyshowdown.core.ui.theme.Tokens
import com.loyshowdown.feature.tools.R
import com.loyshowdown.feature.tools.viewmodel.SpeedRankingViewModel

/** 对比单侧编辑器内容区最大高度（搜索态结果列表 / 已选态整体滚动上限）。 */
private val SIDE_LIST_MAX_HEIGHT = 180.dp

/** 对比弹窗内容区最大高度（超出滚动，防超长屏溢出）。 */
private val DIALOG_CONTENT_MAX_HEIGHT = 420.dp

/**
 * 速度两两对比弹窗（对齐 Web `src/components/speedCompare/SpeedCompareDialog.tsx`）。
 *
 * 需求（2026-09-13 用户确认口径）：
 * - 从速度定位浮窗的「速度对比」按钮进入；A 侧由定位浮窗带入当前配置，B 侧为空需搜索；
 * - 两侧各自可调性格（加速 / 中性 / 减速，默认加速）、速度个体（0/7/8/9/10，默认 10，0 = 未加个体）
 *   与速度加成（固定值与百分比两个独立输入组 + 步进按钮，默认均为 0），两侧可各设各的；
 * - 两侧均选定后实时给出「谁更快 + 速度差」；「重新选择」把该侧清回搜索态。
 *
 * 组件为**无状态渲染层**：形态 / 档位 / 速度 / 判定结果全部由调用方（[SpeedRankingViewModel]）传入，
 * 交互仅上报事件（L1-003）；数值恒由 Rust Core 计算（L1-018）。
 *
 * ✅ 符合 L1-003（UI 零业务）、L1-007（令牌消费）、L2-008（独立组件文件）、L2-011（复用 SpeedConfigSelector）
 */
@Composable
fun SpeedCompareDialog(
    sideA: SpeedRankingViewModel.CompareSideState,
    sideB: SpeedRankingViewModel.CompareSideState,
    result: SpeedCompareResult?,
    onSelectForm: (SpeedRankingViewModel.CompareSide, PetForm?) -> Unit,
    onNatureChange: (SpeedRankingViewModel.CompareSide, SpeedNatureLevel) -> Unit,
    onIvChange: (SpeedRankingViewModel.CompareSide, Int) -> Unit,
    onBonusChange: (SpeedRankingViewModel.CompareSide, SpeedBonus) -> Unit,
    onSearchForms: (String) -> List<PetForm>,
    onClose: () -> Unit,
) {
    Dialog(
        onDismissRequest = onClose,
        properties = DialogProperties(usePlatformDefaultWidth = false),
    ) {
        Surface(
            modifier = Modifier
                .fillMaxWidth()
                .padding(horizontal = Tokens.Spacing.Lg)
                .semantics { testTag = "speed_compare_dialog" },
            shape = RoundedCornerShape(Tokens.Radius.Lg),
            color = MaterialTheme.colorScheme.surface,
        ) {
            Column(
                modifier = Modifier.padding(Tokens.Spacing.Lg),
                verticalArrangement = Arrangement.spacedBy(Tokens.Spacing.Lg),
            ) {
                Text(
                    text = stringResource(R.string.speed_compare_title),
                    fontSize = Tokens.Text.TitleMediumSize,
                    fontWeight = FontWeight.W600,
                    color = LoyThemeColors.TextPrimary,
                )

                Column(
                    modifier = Modifier
                        .heightIn(max = DIALOG_CONTENT_MAX_HEIGHT)
                        .verticalScroll(rememberScrollState()),
                    verticalArrangement = Arrangement.spacedBy(Tokens.Spacing.Md),
                ) {
                    CompareSideEditor(
                        side = SpeedRankingViewModel.CompareSide.A,
                        label = stringResource(R.string.speed_compare_side_a),
                        state = sideA,
                        onSelectForm = onSelectForm,
                        onNatureChange = onNatureChange,
                        onIvChange = onIvChange,
                        onBonusChange = onBonusChange,
                        onSearchForms = onSearchForms,
                    )
                    CompareSideEditor(
                        side = SpeedRankingViewModel.CompareSide.B,
                        label = stringResource(R.string.speed_compare_side_b),
                        state = sideB,
                        onSelectForm = onSelectForm,
                        onNatureChange = onNatureChange,
                        onIvChange = onIvChange,
                        onBonusChange = onBonusChange,
                        onSearchForms = onSearchForms,
                    )

                    if (result != null) {
                        SpeedCompareResultView(result = result)
                    } else {
                        Text(
                            text = stringResource(R.string.speed_compare_pick_both),
                            fontSize = Tokens.Text.CaptionSize,
                            color = LoyThemeColors.TextTertiary,
                        )
                    }
                }

                Row(modifier = Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.End) {
                    Surface(
                        onClick = onClose,
                        shape = RoundedCornerShape(Tokens.Radius.Md),
                        color = LoyThemeColors.Primary,
                    ) {
                        Text(
                            text = stringResource(R.string.speed_compare_close),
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
}

/**
 * 对比单侧编辑区（对齐 Web `SpeedCompareDialog.SideEditor`）：
 * - 未选定 → 搜索框 + 结果列表（即输即搜）；
 * - 已选定 → 立绘 + 名称 + 当前速度 + 档位选择器 + 加成输入 + 「重新选择」。
 */
@Composable
private fun CompareSideEditor(
    side: SpeedRankingViewModel.CompareSide,
    label: String,
    state: SpeedRankingViewModel.CompareSideState,
    onSelectForm: (SpeedRankingViewModel.CompareSide, PetForm?) -> Unit,
    onNatureChange: (SpeedRankingViewModel.CompareSide, SpeedNatureLevel) -> Unit,
    onIvChange: (SpeedRankingViewModel.CompareSide, Int) -> Unit,
    onBonusChange: (SpeedRankingViewModel.CompareSide, SpeedBonus) -> Unit,
    onSearchForms: (String) -> List<PetForm>,
) {
    val prefix = if (side == SpeedRankingViewModel.CompareSide.A) "a" else "b"
    val containerModifier = Modifier
        .fillMaxWidth()
        .clip(RoundedCornerShape(Tokens.Radius.Lg))
        .background(LoyThemeColors.SurfaceSecondary)
        .border(
            border = BorderStroke(1.dp, LoyThemeColors.Divider),
            shape = RoundedCornerShape(Tokens.Radius.Lg),
        )
        .padding(Tokens.Spacing.Md)
        .semantics { testTag = "speed_compare_side_$prefix" }

    val form = state.form
    if (form != null) {
        Column(
            modifier = containerModifier,
            verticalArrangement = Arrangement.spacedBy(Tokens.Spacing.Sm),
        ) {
            Row(
                modifier = Modifier.fillMaxWidth(),
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.spacedBy(Tokens.Spacing.Sm),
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
                Column(modifier = Modifier.weight(1f)) {
                    Text(text = label, fontSize = Tokens.Text.CaptionSecondarySize, color = LoyThemeColors.TextTertiary)
                    Text(
                        text = formLabel(form),
                        fontSize = Tokens.Text.BodySecondarySize,
                        fontWeight = FontWeight.W600,
                        color = LoyThemeColors.TextPrimary,
                        maxLines = 1,
                        overflow = TextOverflow.Ellipsis,
                    )
                }
                Text(
                    text = state.speed?.toString() ?: "—",
                    fontSize = Tokens.Text.H3Size,
                    fontWeight = FontWeight.Bold,
                    color = LoyThemeColors.Primary,
                    modifier = Modifier.semantics { testTag = "speed_compare_speed_$prefix" },
                )
            }

            SpeedConfigSelector(
                natureLevel = state.natureLevel,
                ivUserView = state.ivUserView,
                onNatureChange = { onNatureChange(side, it) },
                onIvChange = { onIvChange(side, it) },
                testIdPrefix = prefix,
            )

            // 速度加成输入（该侧独立设置；与另一侧互不影响）
            SpeedBonusInput(
                bonus = state.bonus,
                onBonusChange = { onBonusChange(side, it) },
                testIdPrefix = prefix,
            )

            Surface(
                onClick = { onSelectForm(side, null) },
                shape = RoundedCornerShape(Tokens.Radius.Sm),
                color = Color.Transparent,
                border = BorderStroke(1.dp, LoyThemeColors.Divider),
                modifier = Modifier
                    .align(Alignment.Start)
                    .semantics { testTag = "speed_compare_reselect_$prefix" },
            ) {
                Text(
                    text = stringResource(R.string.speed_compare_reselect),
                    fontSize = Tokens.Text.CaptionSecondarySize,
                    color = LoyThemeColors.TextSecondary,
                    modifier = Modifier.padding(horizontal = Tokens.Spacing.Md, vertical = Tokens.Spacing.Micro),
                )
            }
        }
        return
    }

    // 未选定：搜索态
    var query by remember { mutableStateOf("") }
    // B25 · ADR-238：即输即搜改 300ms 防抖（与页面主搜索同口径；原 remember(query) 在组合期
    // 同步全量过滤，每键一次主线程扫描，弹窗内输入卡顿）
    var results by remember { mutableStateOf(emptyList<PetForm>()) }
    LaunchedEffect(query) {
        if (query.isBlank()) {
            results = emptyList()
            return@LaunchedEffect
        }
        kotlinx.coroutines.delay(300)
        results = onSearchForms(query)
    }
    Column(
        modifier = containerModifier,
        verticalArrangement = Arrangement.spacedBy(Tokens.Spacing.Xs),
    ) {
        Text(text = label, fontSize = Tokens.Text.CaptionSecondarySize, color = LoyThemeColors.TextTertiary)
        OutlinedTextField(
            value = query,
            onValueChange = { query = it },
            placeholder = { Text(stringResource(R.string.speed_compare_search_placeholder), fontSize = Tokens.Text.BodySecondarySize) },
            singleLine = true,
            textStyle = MaterialTheme.typography.bodySmall,
            modifier = Modifier
                .fillMaxWidth()
                .semantics { testTag = "speed_compare_search_$prefix" },
        )
        when {
            query.isBlank() -> Text(
                text = stringResource(R.string.speed_compare_pick_hint),
                fontSize = Tokens.Text.CaptionSecondarySize,
                color = LoyThemeColors.TextTertiary,
            )

            results.isEmpty() -> Text(
                text = stringResource(R.string.speed_compare_no_result),
                fontSize = Tokens.Text.CaptionSecondarySize,
                color = LoyThemeColors.TextTertiary,
            )

            else -> Column(
                modifier = Modifier
                    .fillMaxWidth()
                    .heightIn(max = SIDE_LIST_MAX_HEIGHT)
                    .verticalScroll(rememberScrollState()),
            ) {
                results.forEach { item ->
                    Row(
                        modifier = Modifier
                            .fillMaxWidth()
                            .clip(RoundedCornerShape(Tokens.Radius.Sm))
                            .clickable { onSelectForm(side, item) }
                            .padding(horizontal = Tokens.Spacing.Sm, vertical = Tokens.Spacing.Sm)
                            .semantics { testTag = "speed_compare_option_${prefix}_${item.id}" },
                        verticalAlignment = Alignment.CenterVertically,
                        horizontalArrangement = Arrangement.spacedBy(Tokens.Spacing.Sm),
                    ) {
                        Text(
                            text = formLabel(item),
                            fontSize = Tokens.Text.CaptionSize,
                            color = LoyThemeColors.TextPrimary,
                            maxLines = 1,
                            overflow = TextOverflow.Ellipsis,
                            modifier = Modifier.weight(1f),
                        )
                        Text(
                            text = item.speed.toString(),
                            fontSize = Tokens.Text.CaptionSize,
                            color = LoyThemeColors.TextTertiary,
                        )
                    }
                }
            }
        }
    }
}
