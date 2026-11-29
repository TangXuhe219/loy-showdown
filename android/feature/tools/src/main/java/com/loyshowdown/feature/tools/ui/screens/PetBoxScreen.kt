package com.loyshowdown.feature.tools.ui.screens

import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.material3.FilterChip
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.filled.ArrowBack
import androidx.compose.material.icons.filled.Refresh
import androidx.compose.material.icons.filled.Upload
import androidx.compose.material3.Button
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.ModalBottomSheet
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Scaffold
import androidx.compose.material3.Text
import androidx.compose.material3.TopAppBar
import androidx.compose.material3.rememberModalBottomSheetState
import androidx.compose.runtime.Composable
import androidx.compose.runtime.collectAsState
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
import androidx.hilt.navigation.compose.hiltViewModel
import com.loyshowdown.core.ui.components.LoyCard
import com.loyshowdown.core.ui.components.PetHeadImage
import com.loyshowdown.core.ui.theme.LoyThemeColors
import com.loyshowdown.core.ui.theme.Tokens
import com.loyshowdown.core.data.model.PetBoxPet
import com.loyshowdown.feature.tools.R
import com.loyshowdown.feature.tools.viewmodel.PetBoxUiState
import com.loyshowdown.feature.tools.viewmodel.PetBoxViewModel

/**
 * 精灵盒子（ADR-295）——账号级全量精灵收藏浏览。
 *
 * 数据来源优先级（页面顶部显式标注，不静默切换）：
 * 1. `live`  本机实时累积器（VPN 采集运行中，打开背包 / 精灵盒子即采集）；
 * 2. `cloud` 云端中转（在 Windows 或其他设备采过，这里只读回放）。
 *
 * 纪律：展示字段全部来自 Rust Core 产出的 `PetBoxSnapshot v1`，端上不另算口径；
 * 不完整采集显式提示 + 机读 `missing` 映射（L1-019）。
 *
 * ✅ 符合 L1-003（只渲染）、L1-013（网络 IO 收敛 Repository）、L1-007（颜色/间距/字号取令牌）
 */
@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun PetBoxScreen(
    onBack: () -> Unit,
    viewModel: PetBoxViewModel = hiltViewModel(),
) {
    val state by viewModel.state.collectAsState()
    val sheetState = rememberModalBottomSheetState(skipPartiallyExpanded = true)
    var selected by remember { mutableStateOf<PetBoxPet?>(null) }
    // ADR-295 §二·十一：主视图切换（0 = 盒子，1 = 背包）。
    var view by remember { mutableIntStateOf(0) }

    Scaffold(
        topBar = {
            TopAppBar(
                title = { Text(stringResource(R.string.pet_box_title)) },
                navigationIcon = {
                    IconButton(onClick = onBack) {
                        Icon(
                            Icons.AutoMirrored.Filled.ArrowBack,
                            contentDescription = stringResource(R.string.back),
                        )
                    }
                },
                actions = {
                    IconButton(onClick = { viewModel.refresh() }) {
                        Icon(Icons.Filled.Refresh, contentDescription = stringResource(R.string.retry))
                    }
                    IconButton(onClick = { viewModel.upload() }) {
                        Icon(Icons.Filled.Upload, contentDescription = stringResource(R.string.pet_box_upload))
                    }
                },
            )
        },
    ) { padding ->
        Column(
            modifier = Modifier
                .fillMaxSize()
                .padding(padding)
                .padding(horizontal = 12.dp),
        ) {
            SourceLine(state)
            state.notice?.let { notice ->
                Text(
                    text = notice,
                    color = LoyThemeColors.Warning,
                    style = MaterialTheme.typography.bodySmall,
                    modifier = Modifier.padding(vertical = 4.dp),
                )
            }
            state.snapshot?.takeIf { it.status == "partial" }?.let { snapshot ->
                // 注意：`joinToString` 不是 inline 函数，`stringResource` 必须先在 `map`（inline）里取好。
                val missingText = snapshot.missing
                    .map { code ->
                        when (code) {
                            "pets" -> stringResource(R.string.pet_box_missing_pets)
                            "box_layout" -> stringResource(R.string.pet_box_missing_box_layout)
                            "slot_refs" -> stringResource(
                                R.string.pet_box_missing_slot_refs,
                                snapshot.slotRefsMissing,
                            )
                            else -> code
                        }
                    }
                    .joinToString("、")
                Text(
                    text = stringResource(R.string.pet_box_partial, missingText),
                    color = LoyThemeColors.Warning,
                    style = MaterialTheme.typography.bodySmall,
                    modifier = Modifier.padding(vertical = 4.dp),
                )
            }
            Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                FilterChip(
                    selected = view == 0,
                    onClick = { view = 0 },
                    label = { Text(stringResource(R.string.pet_box_view_boxes)) },
                )
                FilterChip(
                    selected = view == 1,
                    onClick = { view = 1 },
                    label = { Text(stringResource(R.string.pet_box_view_bag)) },
                )
            }
            OutlinedTextField(
                value = state.search,
                onValueChange = viewModel::setSearch,
                label = { Text(stringResource(R.string.pet_box_search_hint)) },
                singleLine = true,
                modifier = Modifier
                    .fillMaxWidth()
                    .padding(vertical = 6.dp),
            )
            when {
                state.loading -> Box(
                    modifier = Modifier.fillMaxSize(),
                    contentAlignment = Alignment.Center,
                ) {
                    CircularProgressIndicator()
                }

                state.snapshot == null -> EmptyHint(onRefresh = { viewModel.refresh() })

                else -> {
                    val snapshot = state.snapshot!!
                    val visible = snapshot.pets.filter { state.matches(it) }
                    val visibleGids = visible.map { it.gid }.toSet()
                    val petById = remember(snapshot) {
                        snapshot.pets.associateBy { it.gid }
                    }
                    LazyColumn(contentPadding = PaddingValues(bottom = 24.dp)) {
                        if (view == 1 && snapshot.bag != null) {
                            val bag = snapshot.bag!!
                            // ADR-295 §二·十二：编队块随游戏内盒子/背包界面的全量包推送，改队后需重开一次界面。
                            item(key = "bag-note") {
                                Text(
                                    stringResource(R.string.pet_box_bag_refresh_note),
                                    style = MaterialTheme.typography.labelSmall,
                                    color = LoyThemeColors.TextTertiary,
                                    modifier = Modifier.padding(top = 4.dp),
                                )
                            }
                            bag.teams.forEach { team ->
                                item(key = "team-${team.index}") {
                                    LoyCard(modifier = Modifier.padding(top = 8.dp)) {
                                        Row(verticalAlignment = Alignment.CenterVertically) {
                                            Text(
                                                stringResource(R.string.pet_box_bag_team, team.index + 1),
                                                fontWeight = FontWeight.SemiBold,
                                                color = LoyThemeColors.TextPrimary,
                                            )
                                            Spacer(Modifier.width(8.dp))
                                            if (bag.activeTeamIndex == team.index) {
                                                Text(
                                                    stringResource(R.string.pet_box_bag_active),
                                                    style = MaterialTheme.typography.labelSmall,
                                                    color = LoyThemeColors.Success,
                                                )
                                                Spacer(Modifier.width(8.dp))
                                            }
                                            Spacer(Modifier.weight(1f))
                                            Text(
                                                stringResource(R.string.pet_box_box_count, team.members.size),
                                                style = MaterialTheme.typography.labelSmall,
                                                color = LoyThemeColors.TextSecondary,
                                            )
                                        }
                                        Spacer(Modifier.height(6.dp))
                                        BagMemberRow(team.members, petById) { pet -> selected = pet }
                                    }
                                }
                            }
                            if (bag.unassigned.isNotEmpty()) {
                                item(key = "unassigned") {
                                    LoyCard(modifier = Modifier.padding(top = 8.dp)) {
                                        Text(
                                            stringResource(R.string.pet_box_bag_unassigned, bag.unassigned.size),
                                            fontWeight = FontWeight.SemiBold,
                                            color = LoyThemeColors.TextPrimary,
                                        )
                                        Spacer(Modifier.height(6.dp))
                                        BagMemberRow(bag.unassigned, petById) { pet -> selected = pet }
                                    }
                                }
                            }
                        } else {
                            items(snapshot.boxes) { box ->
                                val slots = box.slots.map { gid -> gid?.takeIf { it in visibleGids } }
                                if (slots.any { it != null }) {
                                    BoxCard(
                                        title = stringResource(R.string.pet_box_box_name, box.no),
                                        slots = slots,
                                        petOf = { gid -> snapshot.pets.firstOrNull { it.gid == gid } },
                                        onPick = { selected = it },
                                    )
                                }
                            }
                            val unplaced = visible.filter { it.box == null }
                            if (unplaced.isNotEmpty()) {
                                item {
                                    LoyCard(modifier = Modifier.padding(top = 8.dp)) {
                                        Text(
                                            stringResource(R.string.pet_box_unplaced, unplaced.size),
                                            fontWeight = FontWeight.SemiBold,
                                            color = LoyThemeColors.TextPrimary,
                                        )
                                        unplaced.chunked(6).forEach { row ->
                                            Row(horizontalArrangement = Arrangement.spacedBy(4.dp)) {
                                                row.forEach { pet ->
                                                    PetCell(pet) { selected = pet }
                                                }
                                            }
                                        }
                                    }
                                }
                            }
                        }
                        if (visible.isEmpty()) {
                            item {
                                Text(
                                    stringResource(R.string.pet_box_no_match),
                                    color = LoyThemeColors.TextSecondary,
                                    modifier = Modifier.padding(24.dp),
                                )
                            }
                        }
                    }
                }
            }
        }
    }

    selected?.let { pet ->
        ModalBottomSheet(onDismissRequest = { selected = null }, sheetState = sheetState) {
            PetDetailSheet(pet)
        }
    }
}

@Composable
private fun SourceLine(state: PetBoxUiState) {
    val label = when (state.source) {
        "live" -> stringResource(R.string.pet_box_source_live)
        "cloud" -> stringResource(R.string.pet_box_source_cloud)
        else -> stringResource(R.string.pet_box_source_none)
    }
    Row(
        modifier = Modifier
            .fillMaxWidth()
            .padding(vertical = 6.dp),
        horizontalArrangement = Arrangement.spacedBy(8.dp),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        Text(label, style = MaterialTheme.typography.labelMedium, color = LoyThemeColors.TextSecondary)
        state.snapshot?.capturedAt?.takeIf { it.isNotBlank() }?.let {
            Text(it, style = MaterialTheme.typography.labelSmall, color = LoyThemeColors.TextTertiary)
        }
        Spacer(Modifier.weight(1f))
        state.snapshot?.let {
            Text(
                stringResource(R.string.pet_box_summary, it.pets.size, it.boxes.size),
                style = MaterialTheme.typography.labelSmall,
                color = LoyThemeColors.TextSecondary,
            )
        }
    }
}

@Composable
private fun EmptyHint(onRefresh: () -> Unit) {
    Column(
        modifier = Modifier
            .fillMaxSize()
            .padding(24.dp),
        horizontalAlignment = Alignment.CenterHorizontally,
        verticalArrangement = Arrangement.Center,
    ) {
        Text(
            stringResource(R.string.pet_box_empty_title),
            style = MaterialTheme.typography.titleMedium,
            color = LoyThemeColors.TextPrimary,
        )
        Spacer(Modifier.height(8.dp))
        Text(
            stringResource(R.string.pet_box_empty_desc),
            style = MaterialTheme.typography.bodySmall,
            color = LoyThemeColors.TextSecondary,
        )
        Spacer(Modifier.height(16.dp))
        Button(onClick = onRefresh) { Text(stringResource(R.string.pet_box_refresh)) }
    }
}

@Composable
private fun BoxCard(
    title: String,
    slots: List<String?>,
    petOf: (String) -> PetBoxPet?,
    onPick: (PetBoxPet) -> Unit,
) {
    LoyCard(modifier = Modifier.padding(top = 8.dp)) {
        Row(verticalAlignment = Alignment.CenterVertically) {
            Text(title, fontWeight = FontWeight.SemiBold, color = LoyThemeColors.TextPrimary)
            Spacer(Modifier.weight(1f))
            Text(
                stringResource(R.string.pet_box_box_count, slots.count { it != null }),
                style = MaterialTheme.typography.labelSmall,
                color = LoyThemeColors.TextSecondary,
            )
        }
        Spacer(Modifier.height(6.dp))
        slots.chunked(6).forEach { row ->
            Row(horizontalArrangement = Arrangement.spacedBy(4.dp)) {
                row.forEach { gid ->
                    val pet = gid?.let(petOf)
                    when {
                        pet != null -> PetCell(pet) { onPick(pet) }
                        // 空槽：游戏里本来就空。
                        gid == null -> Box(
                            modifier = Modifier
                                .width(48.dp)
                                .height(72.dp)
                                .border(
                                    width = 1.dp,
                                    color = LoyThemeColors.Divider,
                                    shape = RoundedCornerShape(Tokens.Radius.Md),
                                ),
                        )
                        // 有 gid 但没档案：本次没采到（与空槽区分开）。
                        else -> Box(
                            modifier = Modifier
                                .width(48.dp)
                                .height(72.dp)
                                .border(
                                    width = 1.dp,
                                    color = LoyThemeColors.Warning,
                                    shape = RoundedCornerShape(Tokens.Radius.Md),
                                ),
                            contentAlignment = Alignment.Center,
                        ) {
                            Text(
                                text = stringResource(R.string.pet_box_slot_not_captured),
                                style = MaterialTheme.typography.labelSmall,
                                color = LoyThemeColors.Warning,
                            )
                        }
                    }
                }
            }
            Spacer(Modifier.height(4.dp))
        }
    }
}

@Composable
private fun PetCell(pet: PetBoxPet, onClick: () -> Unit) {
    Column(
        modifier = Modifier
            .width(48.dp)
            .clickable(onClick = onClick),
        horizontalAlignment = Alignment.CenterHorizontally,
    ) {
        PetHeadImage(
            petName = pet.name,
            formName = pet.formName,
            primaryType = pet.primaryType,
            size = 40.dp,
            shiny = pet.shiny,
        )
        Text(
            text = pet.displayName,
            style = MaterialTheme.typography.labelSmall,
            color = LoyThemeColors.TextPrimary,
            maxLines = 1,
            overflow = TextOverflow.Ellipsis,
        )
        Text(
            text = if (pet.level > 0) "Lv.${pet.level}" else "Lv.—",
            style = MaterialTheme.typography.labelSmall,
            color = LoyThemeColors.TextTertiary,
        )
        val medals = listOfNotNull(pet.sizeMedal, pet.voiceMedal)
        if (medals.isNotEmpty()) {
            Text(
                text = medals.joinToString("·"),
                style = MaterialTheme.typography.labelSmall,
                color = LoyThemeColors.Success,
                maxLines = 1,
                overflow = TextOverflow.Ellipsis,
            )
        }
        // ADR-295：异色（配合 PetHeadImage 的 _yise 头像）与炫彩徽章；异色炫彩两枚并列。
        val variantBadges = buildList {
            if (pet.shiny) add(stringResource(R.string.pet_box_badge_shiny))
            if (pet.colorful) add(stringResource(R.string.pet_box_badge_colorful))
        }
        if (variantBadges.isNotEmpty()) {
            Text(
                text = variantBadges.joinToString("·"),
                style = MaterialTheme.typography.labelSmall,
                color = LoyThemeColors.Warning,
                maxLines = 1,
                overflow = TextOverflow.Ellipsis,
            )
        }
    }
}

@Composable
private fun PetDetailSheet(pet: PetBoxPet) {
    Column(
        modifier = Modifier
            .fillMaxWidth()
            .padding(horizontal = 20.dp)
            .padding(bottom = 32.dp),
        verticalArrangement = Arrangement.spacedBy(6.dp),
    ) {
        Row(verticalAlignment = Alignment.CenterVertically) {
            PetHeadImage(
                petName = pet.name,
                formName = pet.formName,
                primaryType = pet.primaryType,
                size = 64.dp,
                shiny = pet.shiny,
            )
            Spacer(Modifier.width(12.dp))
            Column {
                Text(
                    pet.displayName,
                    style = MaterialTheme.typography.titleLarge,
                    color = LoyThemeColors.TextPrimary,
                )
                Text(
                    listOfNotNull(
                        if (pet.level > 0) "Lv.${pet.level}" else "Lv.—",
                        pet.natureName ?: stringResource(R.string.pet_box_nature_unknown),
                        pet.bloodName,
                    ).joinToString(" · "),
                    style = MaterialTheme.typography.bodySmall,
                    color = LoyThemeColors.TextSecondary,
                )
                // 模型下沉 core/data（ADR-301）后跨模块无法 smart cast：先取局部值再判空
                val boxNo = pet.box
                Text(
                    if (boxNo != null) {
                        stringResource(R.string.pet_box_position, boxNo, pet.row ?: 0, pet.col ?: 0)
                    } else {
                        stringResource(R.string.pet_box_position_none)
                    },
                    style = MaterialTheme.typography.labelSmall,
                    color = LoyThemeColors.TextTertiary,
                )
            }
        }
        // 异色/炫彩徽章行（异色炫彩两枚并列；异色本体已由 _yise 头像呈现）
        val variantBadges = buildList {
            if (pet.shiny) add(stringResource(R.string.pet_box_badge_shiny))
            if (pet.colorful) add(stringResource(R.string.pet_box_badge_colorful))
        }
        if (variantBadges.isNotEmpty()) {
            InfoLine(stringResource(R.string.pet_box_variant), variantBadges.joinToString("、"))
        }
        InfoLine(stringResource(R.string.pet_box_detail_height), pet.heightText())
        InfoLine(stringResource(R.string.pet_box_detail_weight), pet.weightText())
        InfoLine(
            stringResource(R.string.pet_box_detail_voice),
            pet.voice?.let { "${it}dB" } ?: "—",
        )
        InfoLine(stringResource(R.string.pet_box_detail_trait), pet.traitName ?: "—")
        InfoLine(stringResource(R.string.pet_box_detail_obtained), pet.obtainedText())
        if (pet.stats.isNotEmpty()) {
            Text(
                stringResource(R.string.pet_box_detail_stats),
                style = MaterialTheme.typography.titleSmall,
                color = LoyThemeColors.TextPrimary,
            )
            pet.stats.forEach { stat ->
                InfoLine(
                    stat.label,
                    stringResource(
                        R.string.pet_box_detail_stat_line,
                        stat.base?.toString() ?: "—",
                        stat.talent?.toString() ?: "—",
                        stat.calc?.toString() ?: "—",
                    ),
                )
            }
        }
        if (pet.skills.isNotEmpty()) {
            Text(
                stringResource(R.string.pet_box_detail_skills),
                style = MaterialTheme.typography.titleSmall,
                color = LoyThemeColors.TextPrimary,
            )
            Text(pet.skills.joinToString(" / "), color = LoyThemeColors.TextPrimary)
        }
        Text(
            stringResource(R.string.pet_box_field_table_warning),
            style = MaterialTheme.typography.labelSmall,
            color = LoyThemeColors.TextTertiary,
        )
    }
}

@Composable
private fun InfoLine(label: String, value: String) {
    Row(Modifier.fillMaxWidth()) {
        Text(
            label,
            style = MaterialTheme.typography.bodySmall,
            color = LoyThemeColors.TextSecondary,
            modifier = Modifier.width(64.dp),
        )
        Text(value, style = MaterialTheme.typography.bodySmall, color = LoyThemeColors.TextPrimary)
    }
}

/** 背包成员行：6 个一排；缺档案的 gid 只渲染空占位，不猜（L1-019）。 */
@Composable
private fun BagMemberRow(
    gids: List<String>,
    petById: Map<String, PetBoxPet>,
    onPick: (PetBoxPet) -> Unit,
) {
    gids.chunked(6).forEach { row ->
        Row(horizontalArrangement = Arrangement.spacedBy(4.dp)) {
            row.forEach { gid ->
                val pet = petById[gid]
                if (pet == null) {
                    Box(
                        modifier = Modifier
                            .width(48.dp)
                            .height(72.dp)
                            .border(
                                width = 1.dp,
                                color = LoyThemeColors.Divider,
                                shape = RoundedCornerShape(Tokens.Radius.Md),
                            ),
                    )
                } else {
                    PetCell(pet) { onPick(pet) }
                }
            }
        }
        Spacer(Modifier.height(4.dp))
    }
}
