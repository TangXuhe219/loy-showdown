package com.loyshowdown.feature.tools.ui.screens

import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ExperimentalLayoutApi
import androidx.compose.foundation.layout.FlowRow
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.Card
import androidx.compose.material3.CardDefaults
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import com.loyshowdown.core.data.constants.SkillAssetMap
import com.loyshowdown.core.data.service.TrainingReferenceIndex
import com.loyshowdown.core.ui.components.Skeleton
import com.loyshowdown.core.ui.components.SkillIcon
import com.loyshowdown.core.ui.theme.LoyThemeColors
import com.loyshowdown.core.ui.theme.Tokens
import com.loyshowdown.feature.tools.R
import com.loyshowdown.feature.tools.ui.components.BloodlineIcon
import com.loyshowdown.feature.tools.viewmodel.TrainingReferenceViewModel
import androidx.hilt.navigation.compose.hiltViewModel
import androidx.lifecycle.compose.collectAsStateWithLifecycle

/**
 * 培养参考分区（精灵图鉴详情 · 配置 Tab · 养成子Tab 分区1，2026-10-14 自「工具-数据」子页迁入）。
 *
 * 展示 BWIKI 培养参考**当前形态**使用分布（training_reference.json：每形态 × 场景 10000
 * 样本池的技能携带率 / 性格 / 天分加点 / 血脉）。第三方聚合样本（DBT-DATA-024），
 * 仅供配装参考；禁止据此回填用户槽位养成（CORR-LINEUP-003）。与 Web
 * PetTrainingReferenceSection 同源同义：按当前形态自动定位（form_uid → pet_name 兜底），
 * 技能行带 SkillIcon、血脉行带 BloodlineIcon、性格行带「（物攻↑ / 物防↓）」加减维备注。
 * 当前形态两场景全无样本 → 整个分区自隐藏（未接入 wiki 的形态不出空壳）。
 */
@Composable
fun TrainingReferenceSection(formUid: String?, petName: String) {
    // B25 · ADR-238 波3：IO 下沉 TrainingReferenceViewModel（原 withContext(IO) 写在
    // Composable 的 LaunchedEffect 里，违反 L1-003）；加载中显示分区骨架（原整块空白）。
    val viewModel: TrainingReferenceViewModel = hiltViewModel()
    val uiState by viewModel.uiState.collectAsStateWithLifecycle()
    var scene by remember { mutableIntStateOf(0) }

    LaunchedEffect(formUid, petName) {
        viewModel.load(formUid, petName)
    }

    if (!uiState.loaded) {
        Skeleton(
            modifier = Modifier
                .fillMaxWidth()
                .padding(bottom = Tokens.Spacing.Lg)
                .height(120.dp),
            borderRadius = Tokens.Radius.Lg,
        )
        return
    }
    val data = uiState.data ?: return
    val hasAnyScene = (data.pvp?.sample ?: 0) > 0 || (data.world?.sample ?: 0) > 0
    if (!hasAnyScene) return
    val sceneData = if (scene == 0) data.pvp else data.world

    Column(
        modifier = Modifier
            .fillMaxWidth()
            .padding(bottom = Tokens.Spacing.Lg),
    ) {
        Text(
            text = stringResource(R.string.training_ref_title),
            fontSize = Tokens.Text.TitleSmallSize,
            fontWeight = FontWeight.SemiBold,
            color = MaterialTheme.colorScheme.onSurface,
        )
        Text(
            text = stringResource(R.string.training_ref_note),
            fontSize = Tokens.Text.TinySize,
            color = MaterialTheme.colorScheme.onSurfaceVariant,
            modifier = Modifier.padding(top = Tokens.Spacing.Xs),
        )
        Row(
            horizontalArrangement = Arrangement.spacedBy(Tokens.Spacing.Sm),
            verticalAlignment = Alignment.CenterVertically,
            modifier = Modifier.padding(vertical = Tokens.Spacing.Sm),
        ) {
            SceneChip(stringResource(R.string.training_ref_scene_pvp), scene == 0) { scene = 0 }
            SceneChip(stringResource(R.string.training_ref_scene_world), scene == 1) { scene = 1 }
            Text(
                text = stringResource(R.string.training_ref_sample_fmt, sceneData?.sample ?: 0),
                fontSize = Tokens.Text.TinySize,
                color = MaterialTheme.colorScheme.onSurfaceVariant,
            )
        }
        UsageBlock(
            title = stringResource(R.string.training_ref_skills),
            rows = sceneData?.skills,
            color = LoyThemeColors.Primary,
            nameWidth = 56.dp,
            leading = { row ->
                SkillIcon(
                    pinyin = SkillAssetMap.getPinyin(row.name),
                    skillName = row.name,
                    size = 16.dp,
                )
            },
        )
        UsageBlock(
            title = stringResource(R.string.training_ref_natures),
            rows = sceneData?.natures,
            color = LoyThemeColors.Success,
            nameWidth = 104.dp,
            showDetail = true,
        )
        UsageBlock(
            title = stringResource(R.string.training_ref_talents),
            rows = sceneData?.talents,
            color = LoyThemeColors.Warning,
            nameWidth = 36.dp,
        )
        UsageBlock(
            title = stringResource(R.string.training_ref_bloods),
            rows = sceneData?.bloods,
            color = LoyThemeColors.Primary,
            nameWidth = 52.dp,
            nameText = { row -> bloodlineDisplayName(row.name) },
            leading = { row ->
                BloodlineIcon(bloodline = bloodlineDisplayName(row.name), size = 16.dp)
            },
        )
    }
}

/** wiki 血脉名（草/首领/污染…）→ 血脉中文名（BloodlineIcon 契约：「草系血脉」/null=首领）。 */
private fun bloodlineDisplayName(name: String): String = when (name) {
    "首领" -> "首领血脉"
    "污染" -> "污染系血脉"
    "奇异" -> "奇异系血脉"
    else -> "${name}系血脉"
}

/**
 * 实战数据分区 · BWIKI 参考配装兜底卡（ADR-124 P4，2026-10-15；Web 同源组件
 * `PetBattleDataWikiFallback`，三端同步）。
 *
 * 语义：图鉴「实战数据」分区本义是「你的对局记录」；本地无该精灵对局时，用 BWIKI 培养
 * 参考（pvp 场景 10000 样本池：众数性格 / 天分 top-3 / 血脉众数 / 技能携带率 top-4）
 * 作参考配装兜底。与上方「培养参考」分区同源但不重复渲染完整分布——本卡只出「配装摘要
 * chips + 技能携带率一行 + 样本数」并显式指向该分区（ADR-124 §二 D3 去重口径）。
 *
 * 口径戳（L1-019 / ADR-093 三档阶梯）：〔参考〕徽章 + 样本数 + 近似声明；无 pvp 样本
 * → 不渲染（不出空壳，不伪造 0）。
 */
@OptIn(ExperimentalLayoutApi::class)
@Composable
fun BattleDataWikiFallbackCard(formUid: String?, petName: String, traitName: String?) {
    // B25 · ADR-238 波3：同样下沉 VM（与上方分区共享同屏实例，键去重只读一次索引）
    val viewModel: TrainingReferenceViewModel = hiltViewModel()
    val uiState by viewModel.uiState.collectAsStateWithLifecycle()

    LaunchedEffect(formUid, petName) {
        viewModel.load(formUid, petName)
    }

    if (!uiState.loaded) return
    val pvp = uiState.data?.pvp ?: return
    if (pvp.sample <= 0) return

    val chips = buildList {
        pvp.natures.firstOrNull()?.let { add(stringResource(R.string.pet_detail_battle_data_wiki_nature, it.name)) }
        traitName?.takeIf { it.isNotEmpty() }?.let { add(stringResource(R.string.pet_detail_battle_data_wiki_trait, it)) }
        if (pvp.talents.isNotEmpty()) {
            add(
                stringResource(
                    R.string.pet_detail_battle_data_wiki_talents,
                    pvp.talents.take(3).joinToString(" / ") { it.name },
                ),
            )
        }
        pvp.bloods.firstOrNull()?.let {
            add(stringResource(R.string.pet_detail_battle_data_wiki_bloodline, bloodlineDisplayName(it.name)))
        }
    }

    Card(
        shape = RoundedCornerShape(Tokens.Radius.Lg),
        colors = CardDefaults.cardColors(containerColor = MaterialTheme.colorScheme.surface),
        modifier = Modifier.fillMaxWidth(),
    ) {
        Column(
            modifier = Modifier
                .fillMaxWidth()
                .padding(Tokens.Spacing.Md),
        ) {
            Row(verticalAlignment = Alignment.CenterVertically) {
                Text(
                    text = stringResource(R.string.pet_detail_battle_data_wiki_source),
                    fontSize = Tokens.Text.CaptionSecondarySize,
                    fontWeight = FontWeight.SemiBold,
                    color = LoyThemeColors.Primary,
                    modifier = Modifier
                        // 2026-10-31 修复：原为 `RoundedCornerShape(999)`——Int 重载是**百分比**
                        // （合法 0..100），999 直接抛 IllegalArgumentException 闪退；药丸形走 Full 令牌。
                        .background(LoyThemeColors.PrimarySoft, RoundedCornerShape(Tokens.Radius.Full))
                        .padding(horizontal = Tokens.Spacing.Sm, vertical = 2.dp),
                )
                Spacer(Modifier.weight(1f))
                Text(
                    text = stringResource(R.string.pet_detail_battle_data_wiki_badge),
                    fontSize = Tokens.Text.TinySize,
                    color = LoyThemeColors.Warning,
                    modifier = Modifier
                        .background(
                            LoyThemeColors.Warning.copy(alpha = 0.14f),
                            RoundedCornerShape(Tokens.Radius.Full),
                        )
                        .padding(horizontal = 5.dp),
                )
            }
            Text(
                text = stringResource(R.string.pet_detail_battle_data_wiki_note),
                fontSize = Tokens.Text.TinySize,
                color = MaterialTheme.colorScheme.onSurfaceVariant,
                modifier = Modifier.padding(top = Tokens.Spacing.Xs),
            )
            if (chips.isNotEmpty()) {
                FlowRow(
                    horizontalArrangement = Arrangement.spacedBy(Tokens.Spacing.Xs),
                    verticalArrangement = Arrangement.spacedBy(Tokens.Spacing.Xs),
                    modifier = Modifier.padding(top = Tokens.Spacing.Sm),
                ) {
                    chips.forEach { chip ->
                        Text(
                            text = chip,
                            fontSize = Tokens.Text.TinySize,
                            color = MaterialTheme.colorScheme.onSurfaceVariant,
                            modifier = Modifier
                                // Int 字面量是百分比（随元素尺寸缩放）→ 令牌 = 4dp（对齐 Web borderRadius: 4）。
                                .background(MaterialTheme.colorScheme.surfaceVariant, RoundedCornerShape(Tokens.Radius.Sm))
                                .padding(horizontal = Tokens.Spacing.Sm, vertical = 2.dp),
                        )
                    }
                }
            }
            if (pvp.skills.isNotEmpty()) {
                FlowRow(
                    horizontalArrangement = Arrangement.spacedBy(Tokens.Spacing.Sm),
                    verticalArrangement = Arrangement.spacedBy(Tokens.Spacing.Xs),
                    modifier = Modifier.padding(top = Tokens.Spacing.Sm),
                ) {
                    Text(
                        text = stringResource(R.string.pet_detail_battle_data_wiki_skills),
                        fontSize = Tokens.Text.TinySize,
                        color = MaterialTheme.colorScheme.onSurfaceVariant,
                    )
                    pvp.skills.take(4).forEach { row ->
                        Row(
                            verticalAlignment = Alignment.CenterVertically,
                            horizontalArrangement = Arrangement.spacedBy(2.dp),
                        ) {
                            SkillIcon(
                                pinyin = SkillAssetMap.getPinyin(row.name),
                                skillName = row.name,
                                size = 16.dp,
                            )
                            Text(
                                text = "${row.name} ${"%.1f".format(row.share * 100)}%",
                                fontSize = Tokens.Text.TinySize,
                                color = MaterialTheme.colorScheme.onSurfaceVariant,
                            )
                        }
                    }
                }
            }
            Text(
                text = stringResource(R.string.pet_detail_battle_data_wiki_sample, pvp.sample),
                fontSize = Tokens.Text.TinySize,
                color = MaterialTheme.colorScheme.onSurfaceVariant,
                modifier = Modifier.padding(top = Tokens.Spacing.Xs),
            )
        }
    }
}

@Composable
private fun SceneChip(label: String, selected: Boolean, onClick: () -> Unit) {
    Text(
        text = label,
        fontSize = Tokens.Text.TinySize,
        color = if (selected) LoyThemeColors.Primary else MaterialTheme.colorScheme.onSurfaceVariant,
        modifier = Modifier
            .background(
                if (selected) LoyThemeColors.Primary.copy(alpha = 0.12f)
                else MaterialTheme.colorScheme.surfaceVariant,
                // 场景 chip 圆角走 chip 令牌（原 `RoundedCornerShape(6)` 是百分比，非 dp）。
                RoundedCornerShape(Tokens.Radius.Chip),
            )
            .clickable(onClick = onClick)
            .padding(horizontal = Tokens.Spacing.Sm, vertical = 2.dp),
    )
}

/**
 * 使用率分区：[可选 leading 图标] [定宽名区（性格带 detail 备注）] [占比条] [百分比]。
 * nameText 允许换名（血脉行显示「X系血脉」全名而非 wiki 单字名）。
 */
@Composable
private fun UsageBlock(
    title: String,
    rows: List<TrainingReferenceIndex.UsageRow>?,
    color: androidx.compose.ui.graphics.Color,
    nameWidth: androidx.compose.ui.unit.Dp,
    showDetail: Boolean = false,
    nameText: (TrainingReferenceIndex.UsageRow) -> String = { it.name },
    leading: (@Composable (TrainingReferenceIndex.UsageRow) -> Unit)? = null,
) {
    Column(modifier = Modifier.padding(bottom = Tokens.Spacing.Md)) {
        Text(
            text = title,
            fontSize = Tokens.Text.BodySmallSize,
            fontWeight = FontWeight.SemiBold,
            color = MaterialTheme.colorScheme.onSurfaceVariant,
            modifier = Modifier.padding(bottom = Tokens.Spacing.Xs),
        )
        if (rows.isNullOrEmpty()) {
            Text(
                text = stringResource(R.string.training_ref_empty_scene),
                fontSize = Tokens.Text.TinySize,
                color = MaterialTheme.colorScheme.onSurfaceVariant,
            )
        } else {
            rows.forEach { row ->
                Row(
                    verticalAlignment = Alignment.CenterVertically,
                    horizontalArrangement = Arrangement.spacedBy(Tokens.Spacing.Sm),
                    modifier = Modifier.padding(vertical = 1.dp),
                ) {
                    leading?.invoke(row)
                    Row(
                        modifier = Modifier
                            .width(nameWidth)
                            .padding(end = Tokens.Spacing.Sm),
                        horizontalArrangement = Arrangement.spacedBy(Tokens.Spacing.Xs),
                        verticalAlignment = Alignment.CenterVertically,
                    ) {
                        Text(
                            text = nameText(row),
                            fontSize = Tokens.Text.TinySize,
                            color = MaterialTheme.colorScheme.onSurface,
                            maxLines = 1,
                            overflow = TextOverflow.Ellipsis,
                        )
                        if (showDetail && !row.detail.isNullOrEmpty()) {
                            Text(
                                text = "（${row.detail}）",
                                fontSize = Tokens.Text.TinySize,
                                color = MaterialTheme.colorScheme.onSurfaceVariant,
                                maxLines = 1,
                                overflow = TextOverflow.Ellipsis,
                            )
                        }
                    }
                    Box(
                        modifier = Modifier
                            .weight(1f)
                            .padding(end = Tokens.Spacing.Sm),
                    ) {
                        Box(
                            modifier = Modifier
                                .fillMaxWidth()
                                // 2026-10-31 修复：空 Box 无高度约束 ⇒ 量出 0dp，占比条整条不可见。
                                // 高度对齐 Web PetTrainingReferenceSection（height: 6）。
                                .height(6.dp)
                                .background(
                                    MaterialTheme.colorScheme.surfaceVariant,
                                    RoundedCornerShape(Tokens.Radius.Sm),
                                ),
                        ) {}
                        Box(
                            modifier = Modifier
                                .fillMaxWidth(row.share.toFloat().coerceIn(0.01f, 1f))
                                // 高度必须与底槽同值显式声明：LazyColumn item 的 maxHeight = 无穷，
                                // 此时 `fillMaxHeight()` 不生效（空 Box 量出 0dp），填充段会不可见。
                                .height(6.dp)
                                .background(color, RoundedCornerShape(Tokens.Radius.Sm)),
                        ) {}
                    }
                    Text(
                        text = String.format("%.1f%%", row.share * 100),
                        fontSize = Tokens.Text.TinySize,
                        color = MaterialTheme.colorScheme.onSurfaceVariant,
                    )
                }
            }
        }
    }
}
