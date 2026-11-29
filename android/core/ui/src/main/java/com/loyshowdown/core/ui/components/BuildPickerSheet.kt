package com.loyshowdown.core.ui.components

import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.filled.Search
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.Icon
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.ModalBottomSheet
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import com.loyshowdown.core.data.constants.PetAssetMap
import com.loyshowdown.core.data.model.PetBuild
import com.loyshowdown.core.data.search.SearchCore
import com.loyshowdown.core.ui.R
import com.loyshowdown.core.ui.theme.LoyThemeColors
import com.loyshowdown.core.ui.theme.Tokens

// ── 「选择已有精灵配置」弹层（2026-09-16 于 DamageCalc 落地，2026-11-03 B4-8 下沉 :core:ui）──

/**
 * 已保存精灵配置选择弹层（B4-8：自 DamageCalcScreen 下沉为共享组件，三处复用——
 * DamageCalc 既有入口 / PetBuildEdit「使用已有配置回灌」/ TeamEdit「使用已有配置」）。
 *
 * 实际实现效果（对齐 Web BuildSelectionDialog / 参考端 PetBuildSelectionDialog）：
 * - 行展示：立绘 + 「精灵名（形态名）」 + 副标题「性格 · 血脉 · N/4 技能」（血脉为空跳过）；
 * - 搜索匹配精灵名 / 形态名；结果计数「共 N 个配置」；
 * - 空态文案「没有匹配的配置，请先在精灵配置页面保存」。
 *
 * 数据契约差异（登记）：Web/参考端行标题支持「配置名 · 精灵名（形态名）」前缀，
 * Android PetBuild 契约无配置名字段（pet_builds 表无 name 列），标题回退为
 * 「精灵名（形态名）」、搜索不含配置名——与 PetBuildListScreen 既有展示口径一致。
 */
@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun BuildPickerSheet(
    builds: List<PetBuild>,
    onSelect: (PetBuild) -> Unit,
    onDismiss: () -> Unit,
) {
    var query by remember { mutableStateOf("") }
    val filtered = remember(builds, query) {
        // 统一搜索核心（ADR-121）：字段=精灵名/形态名，口径与全应用一致（空查询返回原列表）
        SearchCore.filter(builds, query) { listOf(it.petName, it.formName) }
    }
    ModalBottomSheet(
        onDismissRequest = onDismiss,
        shape = RoundedCornerShape(topStart = Tokens.Radius.Xl, topEnd = Tokens.Radius.Xl),
    ) {
        Column(
            modifier = Modifier
                .fillMaxWidth()
                .padding(horizontal = Tokens.Spacing.Md),
        ) {
            Text(
                text = stringResource(R.string.build_picker_title),
                fontWeight = FontWeight.Bold,
                fontSize = Tokens.Text.TitleLargeSize,
            )
            Text(
                text = stringResource(R.string.build_picker_subtitle),
                fontSize = Tokens.Text.CaptionSecondarySize,
                color = LoyThemeColors.TextTertiary,
                modifier = Modifier.padding(top = Tokens.Spacing.Chip),
            )
            // 搜索框收编基座（B54 W3）
            LoySearchField(
                value = query,
                onValueChange = { query = it },
                hint = stringResource(R.string.build_picker_search_hint),
                modifier = Modifier
                    .fillMaxWidth()
                    .padding(vertical = Tokens.Spacing.Sm),
            )
            // 结果计数（对齐参考端「共 N 个配置」）。
            Text(
                text = stringResource(R.string.build_picker_count, filtered.size),
                fontSize = Tokens.Text.CaptionSize,
                color = LoyThemeColors.TextTertiary,
                modifier = Modifier.padding(bottom = Tokens.Spacing.Xs),
            )
            if (filtered.isEmpty()) {
                Text(
                    text = stringResource(R.string.build_picker_empty),
                    style = MaterialTheme.typography.bodyMedium,
                    color = LoyThemeColors.TextTertiary,
                    textAlign = androidx.compose.ui.text.style.TextAlign.Center,
                    modifier = Modifier
                        .fillMaxWidth()
                        .padding(vertical = Tokens.Spacing.Xl),
                )
            } else {
                LazyColumn(
                    // B25 · ADR-238：固定高 400dp → heightIn 上限（内容少时收缩，小屏由 sheet 约束兜底）
                    modifier = Modifier
                        .fillMaxWidth()
                        .heightIn(max = 400.dp),
                ) {
                    items(filtered, key = { it.id }) { build ->
                        BuildRow(build = build, onClick = { onSelect(build) })
                    }
                }
            }
            Spacer(Modifier.height(Tokens.Spacing.Md))
        }
    }
}

/** 配置列表行（立绘 + 标题 + 副标题；副标题口径见 [buildPickerSubtitle]）。 */
@Composable
private fun BuildRow(build: PetBuild, onClick: () -> Unit) {
    Row(
        verticalAlignment = Alignment.CenterVertically,
        modifier = Modifier
            .fillMaxWidth()
            .clickable(onClick = onClick)
            .padding(vertical = Tokens.Spacing.Sm),
    ) {
        PetSpriteImage(
            // 形态级优先（2026-11-06，CORR-LINEUP-029）：配置带 formName 时按形态取图，
            // 形态名空/未命中才回落 default，否则变体配置会显示成默认形态立绘。
            pinyin = PetAssetMap.getPinyinByFormName(build.petName, build.formName)
                ?: PetAssetMap.getPinyin(build.petName),
            petName = build.petName,
            size = 44.dp,
        )
        Spacer(Modifier.width(Tokens.Spacing.Sm))
        Column(modifier = Modifier.weight(1f)) {
            Text(
                text = stringResource(
                    R.string.build_row_title,
                    build.petName,
                    build.formName.ifEmpty { stringResource(R.string.build_picker_default_form) },
                ),
                style = MaterialTheme.typography.bodyMedium,
                fontWeight = FontWeight.SemiBold,
                maxLines = 1,
                overflow = TextOverflow.Ellipsis,
            )
            Spacer(Modifier.height(Tokens.Spacing.Chip))
            Text(
                text = buildPickerSubtitle(build),
                style = MaterialTheme.typography.bodySmall,
                color = LoyThemeColors.TextSecondary,
                maxLines = 1,
                overflow = TextOverflow.Ellipsis,
            )
        }
    }
}

/** 副标题：性格 · 血脉 · N/4 技能（血脉为空跳过，对齐参考端 _formatSubtitle；文案走资源）。 */
@Composable
private fun buildPickerSubtitle(build: PetBuild): String {
    val parts = mutableListOf(build.nature)
    if (build.bloodline.isNotEmpty()) parts += build.bloodline
    parts += stringResource(R.string.build_picker_skill_count, build.skillIds.size)
    return parts.joinToString(" · ")
}
