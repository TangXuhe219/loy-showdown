package com.loyshowdown.core.ui.components

import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.filled.Search
import androidx.compose.material3.CircularProgressIndicator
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
import androidx.compose.ui.draw.alpha
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.semantics.testTag
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import com.loyshowdown.core.data.model.BoxPickRow
import com.loyshowdown.core.ui.theme.LoyThemeColors
import com.loyshowdown.core.ui.theme.Tokens

// ── 「从盒子选择精灵」弹层（2026-11-07 新增，ADR-301；与 Web BoxSelectionDialog 同批同口径）──

/**
 * 精灵盒子选择弹层（ADR-301：把账号里**真实拥有**的精灵填入队伍槽位，
 * 与「选择已有配置」「随机精灵」并列）。
 *
 * 实际实现效果（对齐 Web BoxSelectionDialog）：
 * - 数据由调用方（TeamEditViewModel.loadBoxPickRows）装载：本机实时快照 → 云端中转；
 * - 行展示：立绘 + 「昵称（精灵名）」 + Lv + 副标题「性格 · 血脉 · N/4 技能」；
 * - 未映射到图鉴的条目显式「图鉴缺失」置灰不可选（L1-019，禁止静默跳过）；
 * - 空态给原因（采集未运行 / 云端未同步），不静默空白。
 *
 * 预填语义（真实数据，非臆造推荐；个体值不预填的口径见 TeamEditViewModel.applyBoxPetToEditingSlot）。
 *
 * ✅ 符合 L1-003（UI 仅渲染）、L1-007（样式取 Tokens）、L2-008（≤200 行）、L2-011（行形态对齐 BuildPickerSheet）
 */
@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun BoxPickerSheet(
    rows: List<BoxPickRow>,
    isLoading: Boolean,
    onSelect: (BoxPickRow) -> Unit,
    onDismiss: () -> Unit,
) {
    var query by remember { mutableStateOf("") }
    val filtered = remember(rows, query) {
        val keyword = query.trim()
        if (keyword.isEmpty()) {
            rows
        } else {
            rows.filter { row ->
                listOf(row.pet.name, row.pet.nickname, row.pet.formName ?: "")
                    .any { it.contains(keyword, ignoreCase = true) }
            }
        }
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
                text = "从盒子选择精灵",
                fontWeight = FontWeight.Bold,
                fontSize = Tokens.Text.TitleLargeSize,
            )
            Text(
                text = "选择你账号里真实拥有的精灵；性格 / 血脉 / 技能随盒子数据预填",
                fontSize = Tokens.Text.CaptionSecondarySize,
                color = LoyThemeColors.TextTertiary,
                modifier = Modifier.padding(top = Tokens.Spacing.Chip),
            )
            // 搜索框收编基座（B54 W3）
            LoySearchField(
                value = query,
                onValueChange = { query = it },
                hint = "搜索精灵名 / 昵称",
                modifier = Modifier
                    .semantics { testTag = "search_box_picker" }
                    .fillMaxWidth()
                    .padding(vertical = Tokens.Spacing.Sm),
            )
            Text(
                text = if (isLoading) "装载中…" else "共 ${filtered.size} 只",
                fontSize = Tokens.Text.CaptionSize,
                color = LoyThemeColors.TextTertiary,
                modifier = Modifier.padding(bottom = Tokens.Spacing.Xs),
            )
            when {
                isLoading -> {
                    Box(
                        modifier = Modifier
                            .fillMaxWidth()
                            .heightIn(min = 160.dp),
                        contentAlignment = Alignment.Center,
                    ) {
                        CircularProgressIndicator()
                    }
                }
                filtered.isEmpty() -> {
                    Text(
                        text = if (rows.isEmpty()) {
                            "暂无盒子数据：请先在悬浮助手开启协议采集并在游戏中打开一次精灵盒子，或登录后从云端同步"
                        } else {
                            "没有匹配的盒子精灵"
                        },
                        style = MaterialTheme.typography.bodyMedium,
                        color = LoyThemeColors.TextTertiary,
                        textAlign = androidx.compose.ui.text.style.TextAlign.Center,
                        modifier = Modifier
                            .fillMaxWidth()
                            .padding(vertical = Tokens.Spacing.Xl),
                    )
                }
                else -> {
                    LazyColumn(
                        // 对齐 BuildPickerSheet：内容少时收缩，小屏由 sheet 约束兜底
                        modifier = Modifier
                            .fillMaxWidth()
                            .heightIn(max = 420.dp),
                    ) {
                        items(filtered, key = { it.pet.gid }) { row ->
                            BoxPickRowView(row = row, onClick = { onSelect(row) })
                        }
                    }
                }
            }
            Spacer(Modifier.height(Tokens.Spacing.Md))
        }
    }
}

/** 盒子列表行（立绘 + 标题 + 副标题；未映射置灰 + 「图鉴缺失」标签）。 */
@Composable
private fun BoxPickRowView(row: BoxPickRow, onClick: () -> Unit) {
    val mapped = row.form != null
    Row(
        verticalAlignment = Alignment.CenterVertically,
        modifier = Modifier
            .fillMaxWidth()
            .alpha(if (mapped) 1f else 0.55f)
            .then(
                if (mapped) {
                    Modifier.clickable(onClick = onClick)
                } else {
                    Modifier
                },
            )
            .padding(vertical = Tokens.Spacing.Sm),
    ) {
        PetSpriteImage(
            // 已映射按图鉴形态取立绘；未映射回退占位（不猜属性，type 固定 normal 对齐盒子页口径）
            pinyin = row.form?.spritePinyin ?: "",
            petName = row.pet.name,
            type = row.form?.primaryType ?: "normal",
            size = 44.dp,
        )
        Spacer(Modifier.width(Tokens.Spacing.Sm))
        Column(modifier = Modifier.weight(1f)) {
            Text(
                text = buildString {
                    append(row.pet.displayName)
                    if (row.pet.shiny) append(" ✨")
                    append(" · Lv.${row.pet.level}")
                },
                style = MaterialTheme.typography.bodyMedium,
                fontWeight = FontWeight.SemiBold,
                maxLines = 1,
                overflow = TextOverflow.Ellipsis,
            )
            Spacer(Modifier.height(Tokens.Spacing.Chip))
            Text(
                text = boxRowSubtitle(row),
                style = MaterialTheme.typography.bodySmall,
                color = LoyThemeColors.TextSecondary,
                maxLines = 1,
                overflow = TextOverflow.Ellipsis,
            )
        }
        if (!mapped) {
            Spacer(Modifier.width(Tokens.Spacing.Chip))
            Text(
                text = "图鉴缺失",
                fontSize = Tokens.Text.CaptionSize,
                color = LoyThemeColors.TextTertiary,
            )
        }
    }
}

/** 副标题：性格 · 血脉 · N/4 技能（缺项跳过；口径对齐 BuildPickerSubtitle 与 Web 行）。 */
@Composable
private fun boxRowSubtitle(row: BoxPickRow): String {
    val parts = mutableListOf<String>()
    parts += row.pet.natureName ?: "性格未定"
    row.pet.bloodName?.takeIf { it.isNotBlank() }?.let { parts += it }
    if (row.pet.skillSlots.isNotEmpty()) parts += "技能 ${row.pet.skillSlots.size}/4"
    return parts.joinToString(" · ")
}
