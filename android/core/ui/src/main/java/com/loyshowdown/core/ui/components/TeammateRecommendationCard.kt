package com.loyshowdown.core.ui.components

import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ExperimentalLayoutApi
import androidx.compose.foundation.layout.FlowRow
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.filled.Add
import androidx.compose.material3.Button
import androidx.compose.material3.Card
import androidx.compose.material3.CardDefaults
import androidx.compose.material3.Icon
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import com.loyshowdown.core.data.constants.PetAssetMap
import com.loyshowdown.core.data.model.PetBuild
import com.loyshowdown.core.data.model.TeammateRecommendationResult
import com.loyshowdown.core.ui.theme.LoyThemeColors
import com.loyshowdown.core.ui.theme.Tokens

/**
 * 队友推荐卡片（队伍编辑页「阵容未满 6 只」时展示）。
 *
 * 对齐 Flutter lib/widgets/teammate_recommendation_card.dart + teammate_recommendation_content.dart。
 *
 * 职责（L1-003）：纯渲染，业务计算（推荐引擎 top-1、排除集、常见配置解析）全部由
 * 调用方完成并传入 [TeammateRecommendationResult]，组件不感知推荐引擎 / Provider。
 *
 * 展示结构（对齐 Flutter TeammateRecommendationBody）：
 * - 头部：精灵立绘（56dp）+ 精灵名 / 形态名
 * - 缺口标签（[TeammateRecommendationResult.gapTags]，DisplayTagList 展示）
 * - 推荐理由（「推荐理由：…」）
 * - 配置行：性格 / 个体值 / 血脉（对齐 Flutter _configRow）
 * - 技能行（skillNames，无数据时「暂无技能数据」）+ 「（默认推荐）」标注
 * - 操作：FilledButton「加入阵容」+ TextButton「换一个」，回调由父页接线
 *
 * @param result 已解析好配置的推荐结果（含可直接入槽的 [PetBuild]）
 * @param onAddBuild 点击「加入阵容」回调（父页负责插入空槽 + 同家族校验，参数为 [PetBuild]）
 * @param onExclude 点击「换一个」回调（父页把该形态加入排除集并重渲染）
 * @param modifier 布局修饰符
 *
 * ✅ 符合 L1-003（纯渲染）、L1-007（令牌化）、L2-011（组件复用）
 */
@Composable
fun TeammateRecommendationCard(
    result: TeammateRecommendationResult,
    onAddBuild: (PetBuild) -> Unit,
    onExclude: () -> Unit,
    modifier: Modifier = Modifier,
) {
    val build = result.build

    // 队友推荐卡（B54 W3）：M3 Card → LoyCard(Elevated)
    LoyCard(
        variant = LoyCardVariant.Elevated,
        shape = RoundedCornerShape(Tokens.Radius.Lg),
        contentPadding = PaddingValues(0.dp),
        modifier = modifier.fillMaxWidth(),
    ) {
        Column(modifier = Modifier.padding(Tokens.Spacing.Md)) {
            // ── 头部：立绘 + 名称 ──
            Row(verticalAlignment = Alignment.Top) {
                PetSpriteImage(
                    // 形态级优先（2026-11-06，CORR-LINEUP-029）：推荐配置带形态名时按形态取图，
                    // 否则推荐出的变体形态会被画成该精灵的默认形态。
                    pinyin = PetAssetMap.getPinyinByFormName(build.petName, build.formName)
                        ?: PetAssetMap.getPinyin(build.petName),
                    petName = build.petName,
                    type = build.primaryType,
                    size = 56.dp,
                )
                Spacer(Modifier.width(Tokens.Spacing.Md))
                Column {
                    Text(
                        text = build.petName,
                        style = MaterialTheme.typography.titleMedium,
                        maxLines = 1,
                        overflow = TextOverflow.Ellipsis,
                    )
                    if (build.formName.isNotEmpty()) {
                        Text(
                            text = build.formName,
                            style = MaterialTheme.typography.bodySmall,
                            color = LoyThemeColors.TextTertiary,
                            maxLines = 1,
                            overflow = TextOverflow.Ellipsis,
                        )
                    }
                }
            }

            // ── 缺口标签 ──
            if (result.gapTags.isNotEmpty()) {
                Spacer(Modifier.height(Tokens.Spacing.Sm))
                DisplayTagList(tags = result.gapTags)
            }

            // ── 推荐理由 ──
            Spacer(Modifier.height(Tokens.Spacing.Sm))
            Text(
                text = "推荐理由：${result.reason}",
                style = MaterialTheme.typography.bodySmall,
                color = LoyThemeColors.TextSecondary,
            )

            // ── 配置行（性格 / 个体值 / 血脉）──
            Spacer(Modifier.height(Tokens.Spacing.Sm))
            ConfigRow(label = "性格", value = build.nature.ifEmpty { "无修正" })
            ConfigRow(label = "个体值", value = ivSummary(build))
            ConfigRow(label = "血脉", value = build.bloodline.ifEmpty { "默认（首个系别）" })

            // ── 技能 ──
            Spacer(Modifier.height(Tokens.Spacing.Sm))
            Row(verticalAlignment = Alignment.CenterVertically) {
                Text(
                    text = "技能",
                    style = MaterialTheme.typography.bodySmall,
                    color = LoyThemeColors.TextTertiary,
                )
                if (result.skillsAreDefault) {
                    Spacer(Modifier.width(Tokens.Spacing.Xs))
                    Text(
                        text = "（默认推荐）",
                        style = MaterialTheme.typography.labelMedium,
                        color = LoyThemeColors.TextSecondary,
                    )
                }
            }
            Spacer(Modifier.height(Tokens.Spacing.Xs))
            if (build.skillNames.isEmpty()) {
                Text(
                    text = "暂无技能数据",
                    style = MaterialTheme.typography.bodySmall,
                    color = LoyThemeColors.TextTertiary,
                )
            } else {
                SkillNameFlow(skillNames = build.skillNames)
            }

            // ── 操作按钮：加入阵容 / 换一个（回调由父页接线）──
            Spacer(Modifier.height(Tokens.Spacing.Md))
            Row(verticalAlignment = Alignment.CenterVertically) {
                Button(
                    onClick = { onAddBuild(build) },
                    modifier = Modifier.weight(1f),
                ) {
                    Icon(
                        imageVector = Icons.Filled.Add,
                        contentDescription = null,
                        modifier = Modifier.size(18.dp),
                    )
                    Spacer(Modifier.width(Tokens.Spacing.Xs))
                    Text("加入阵容")
                }
                Spacer(Modifier.width(Tokens.Spacing.Sm))
                TextButton(onClick = onExclude) {
                    Text("换一个")
                }
            }
        }
    }
}

/** 单行配置（标签 + 值，对齐 Flutter _configRow：标签定宽 44dp，左对齐）。 */
@Composable
private fun ConfigRow(
    label: String,
    value: String,
) {
    Row(modifier = Modifier.padding(bottom = Tokens.Spacing.Chip)) {
        Text(
            text = label,
            style = MaterialTheme.typography.bodySmall,
            color = LoyThemeColors.TextTertiary,
            modifier = Modifier.width(44.dp),
        )
        Text(
            text = value,
            style = MaterialTheme.typography.bodyMedium,
        )
    }
}

/** 技能名流式排列（Android 简化：无技能图标，仅文本，对齐 Flutter Wrap + labelSmall）。 */
@OptIn(ExperimentalLayoutApi::class)
@Composable
private fun SkillNameFlow(skillNames: List<String>) {
    FlowRow(
        horizontalArrangement = Arrangement.spacedBy(Tokens.Spacing.Sm),
        verticalArrangement = Arrangement.spacedBy(Tokens.Spacing.Xs),
    ) {
        skillNames.forEach { name ->
            Text(
                text = name,
                fontSize = Tokens.Text.CaptionSize,
                color = LoyThemeColors.TextSecondary,
                maxLines = 1,
                overflow = TextOverflow.Ellipsis,
            )
        }
    }
}

/**
 * 个体加点摘要（对齐 Flutter utils/stat_labels.dart 的 ivLabelSummary）。
 *
 * 列出已加点属性（>0），如「生命/魔攻/速度 +60」；全部为 0 时返回「无加点」。
 */
private fun ivSummary(build: PetBuild): String {
    val boosted = buildList {
        if (build.ivHp > 0) add("生命")
        if (build.ivAttack > 0) add("物攻")
        if (build.ivMagicAttack > 0) add("魔攻")
        if (build.ivDefense > 0) add("物防")
        if (build.ivMagicDefense > 0) add("魔防")
        if (build.ivSpeed > 0) add("速度")
    }
    return if (boosted.isEmpty()) "无加点" else boosted.joinToString("/") + " +60"
}
