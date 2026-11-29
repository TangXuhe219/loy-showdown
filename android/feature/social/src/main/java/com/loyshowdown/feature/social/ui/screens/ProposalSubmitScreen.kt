package com.loyshowdown.feature.social.ui.screens

import androidx.annotation.StringRes
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.filled.ArrowBack
import androidx.compose.material.icons.filled.Add
import androidx.compose.material.icons.filled.RemoveCircleOutline
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.draw.shadow
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.semantics.testTag
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.hilt.navigation.compose.hiltViewModel
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import androidx.navigation.NavController
import com.loyshowdown.core.ui.components.BackToTopFab
import com.loyshowdown.core.ui.components.HarmonyTopBar
import com.loyshowdown.core.ui.components.LoyTextField
import com.loyshowdown.core.ui.components.loyCardShadow
import com.loyshowdown.core.ui.theme.LoyThemeColors
import com.loyshowdown.core.ui.theme.Tokens
import com.loyshowdown.feature.social.R
import com.loyshowdown.feature.social.viewmodel.ProposalViewModel

/**
 * 数据提案提交页。
 *
 * 实际实现效果（2026-08-23 首版；2026-09-16 P1-16' 三类目标补齐）：
 * - 入口：SkillDetailScreen「反馈」（skill）/ PetDetailScreen（pet_form）带目标参数；
 *   页内目标类型三选 chips（精灵/技能/精灵技能池，对齐 Web DataProposalSubmitPage
 *   targetOptions；pet_form_skill 复用 skill 字段集，原值需用户自行确认）
 * - 目标信息卡：目标名 + 数据包族/版本（对齐 Flutter _TargetInfoCard + _MetaRow）
 * - 数据包就绪校验：packFamilyId/packVersion 缺失时显示警告卡 + 禁用提交（对齐 Flutter _buildPackWarning）
 * - 字段 diff 编辑器：字段 chips（契约集合 skill 18 / pet_form 46〔2026-09-21 扩全为权威库
 *   全部非红线字段，对齐 Web PET_FORM_FIELD_DEFS〕，身份红线 pokedex_no/pet_name/form_name
 *   与标识符 id/form_uid 不在集合）
 *   + 原值只读（VM 从目标实例推导，随行提交 oldValue）+ 新值输入 + 删除/添加行
 * - 理由 / 来源引用（必填）+ 提交按钮（对齐 Flutter _ReasonCard/_SourceRefCard/_SubmitButton）
 * - 提交成功后 pop 回详情页 + SnackBar 提示（对齐 Flutter ref.listen 副作用）
 *
 * ✅ 符合 L1-003（UI 零业务逻辑：原值推导在 VM）
 * ✅ 符合 L1-007（令牌化 UI）
 * ✅ 符合 L2-005~008（Compose 编码规范）
 */

// ── 字段 key → 展示标签（文案对齐 Web data_proposal_field_* zh-CN；key = 服务端契约字段名） ──

private val fieldLabelRes: Map<String, Int> = mapOf(
    // skill 18 项
    "type" to R.string.proposal_submit_field_type,
    "category" to R.string.proposal_submit_field_category,
    "usage" to R.string.proposal_submit_field_usage,
    "cost_base" to R.string.proposal_submit_field_cost_base,
    "cost_turn_reduction" to R.string.proposal_submit_field_cost_turn_reduction,
    "power_value" to R.string.proposal_submit_field_power,
    "power_description" to R.string.proposal_submit_field_power_description,
    "max_hits" to R.string.proposal_submit_field_max_hits,
    "priority" to R.string.proposal_submit_field_priority,
    "description" to R.string.proposal_submit_field_description,
    "defense_damage_reduction" to R.string.proposal_submit_field_defense_damage_reduction,
    "counter_type" to R.string.proposal_submit_field_counter_type,
    "counter_damage_multiplier" to R.string.proposal_submit_field_counter_damage_multiplier,
    "has_effects" to R.string.proposal_submit_field_has_effects,
    "transmission" to R.string.proposal_submit_field_transmission,
    "is_combo" to R.string.proposal_submit_field_is_combo,
    "is_interrupt" to R.string.proposal_submit_field_is_interrupt,
    "is_charge_skill" to R.string.proposal_submit_field_is_charge_skill,
    // pet_form 46 项（2026-09-21 扩全：权威库全部非红线字段；description 覆写为通用「描述」）
    "primary_type" to R.string.proposal_submit_field_primary_type,
    "secondary_type" to R.string.proposal_submit_field_secondary_type,
    "hp" to R.string.proposal_submit_field_hp,
    "attack" to R.string.proposal_submit_field_attack,
    "magic_attack" to R.string.proposal_submit_field_magic_attack,
    "defense" to R.string.proposal_submit_field_defense,
    "magic_defense" to R.string.proposal_submit_field_magic_defense,
    "speed" to R.string.proposal_submit_field_speed,
    "stat_total" to R.string.proposal_submit_field_stat_total,
    "trait_name" to R.string.proposal_submit_field_trait_name,
    "trait_description" to R.string.proposal_submit_field_trait_description,
    "sprite_url" to R.string.proposal_submit_field_sprite_url,
    "icon_url" to R.string.proposal_submit_field_icon_url,
    "bwiki_link" to R.string.proposal_submit_field_bwiki_link,
    "evolve_level" to R.string.proposal_submit_field_evolve_level,
    "evolve_condition" to R.string.proposal_submit_field_evolve_condition,
    "pet_name_en" to R.string.proposal_submit_field_pet_name_en,
    "form_name_en" to R.string.proposal_submit_field_form_name_en,
    "form_type" to R.string.proposal_submit_field_form_type,
    "form_index" to R.string.proposal_submit_field_form_index,
    "base_form_id" to R.string.proposal_submit_field_base_form_id,
    "is_primary_form" to R.string.proposal_submit_field_is_primary_form,
    "trait_name_en" to R.string.proposal_submit_field_trait_name_en,
    "trait_uid" to R.string.proposal_submit_field_trait_uid,
    "leader_trait_name" to R.string.proposal_submit_field_leader_trait_name,
    "leader_trait_name_en" to R.string.proposal_submit_field_leader_trait_name_en,
    "is_leader_form" to R.string.proposal_submit_field_is_leader_form,
    "is_boss_form" to R.string.proposal_submit_field_is_boss_form,
    "description_en" to R.string.proposal_submit_field_description_en,
    "height_min" to R.string.proposal_submit_field_height_min,
    "height_max" to R.string.proposal_submit_field_height_max,
    "weight_min" to R.string.proposal_submit_field_weight_min,
    "weight_max" to R.string.proposal_submit_field_weight_max,
    "star_value" to R.string.proposal_submit_field_star_value,
    "review_price" to R.string.proposal_submit_field_review_price,
    "family_id" to R.string.proposal_submit_field_family_id,
    "evolution_stage" to R.string.proposal_submit_field_evolution_stage,
    "evolves_from_uid" to R.string.proposal_submit_field_evolves_from_uid,
    "distribution" to R.string.proposal_submit_field_distribution,
    "gender_ratio" to R.string.proposal_submit_field_gender_ratio,
    "egg_group" to R.string.proposal_submit_field_egg_group,
    "talent_list" to R.string.proposal_submit_field_talent_list,
    "topic_list" to R.string.proposal_submit_field_topic_list,
    "packet_form_id" to R.string.proposal_submit_field_packet_form_id,
    "game_pet_id" to R.string.proposal_submit_field_game_pet_id,
)

@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun ProposalSubmitScreen(
    navController: NavController,
    viewModel: ProposalViewModel = hiltViewModel(),
) {
    val uiState by viewModel.uiState.collectAsStateWithLifecycle()
    val formState = uiState.submitForm

    val snackbarHostState = remember { SnackbarHostState() }

    // 表单区滚动源（供回到顶部浮球复用）
    val scrollState = rememberScrollState()

    // 一次性操作结果（提交成功/失败）经 SnackBar 消费；成功后 pop 回详情页。
    LaunchedEffect(uiState.actionMessage) {
        uiState.actionMessage?.let { msg ->
            snackbarHostState.showSnackbar(msg)
            viewModel.consumeActionMessage()
        }
    }
    LaunchedEffect(formState.isSubmitted) {
        if (formState.isSubmitted) {
            navController.popBackStack()
        }
    }

    Scaffold(
        modifier = Modifier.semantics { testTag = "scaffold_proposal_submit" },
        snackbarHost = { SnackbarHost(snackbarHostState) },
        // 回到顶部（滚动超过一屏显示，公共组件 BackToTopFab）
        floatingActionButton = { BackToTopFab(scrollState = scrollState) },
        topBar = {
            HarmonyTopBar(
                modifier = Modifier.semantics { testTag = "appbar_proposal_submit" },
                title = { Text(stringResource(R.string.proposal_submit_title)) },
                navigationIcon = {
                    IconButton(onClick = { navController.popBackStack() }) {
                        Icon(Icons.AutoMirrored.Filled.ArrowBack, contentDescription = stringResource(R.string.back))
                    }
                },
                colors = TopAppBarDefaults.topAppBarColors(
                    containerColor = MaterialTheme.colorScheme.surface,
                ),
            )
        },
    ) { padding ->
        Column(
            modifier = Modifier
                .fillMaxSize()
                .padding(padding)
                .verticalScroll(scrollState)
                .padding(horizontal = Tokens.Spacing.Md),
        ) {
            Spacer(Modifier.height(Tokens.Spacing.Md))

            // ── 目标信息卡（对齐 Flutter _TargetInfoCard：目标 + 数据包族/版本）──
            TargetInfoCard(formState = formState)

            Spacer(Modifier.height(Tokens.Spacing.Sm))

            // ── 目标类型三选（对齐 Web DataProposalSubmitPage targetOptions chips：
            //    精灵 / 技能 / 精灵技能池；路由入口预填，页内可切换）──
            TargetTypeChips(
                current = formState.targetType,
                onSelect = { viewModel.setTargetType(it) },
            )

            Spacer(Modifier.height(Tokens.Spacing.Sm))

            // ── 数据包就绪警告（对齐 Flutter _buildPackWarning）──
            if (!formState.packReady) {
                FormSection(title = stringResource(R.string.proposal_submit_pack_not_ready_title)) {
                    Text(
                        text = stringResource(R.string.proposal_submit_pack_not_ready_desc),
                        style = MaterialTheme.typography.bodySmall,
                        color = LoyThemeColors.Error,
                    )
                }
                Spacer(Modifier.height(Tokens.Spacing.Sm))
            }

            // ── 字段 diff 编辑器（对齐 Flutter _FieldChangesCard）──
            FormSection(title = stringResource(R.string.proposal_submit_field_change_title)) {
                Text(
                    text = stringResource(R.string.proposal_submit_field_change_hint),
                    style = MaterialTheme.typography.bodySmall,
                    color = LoyThemeColors.TextSecondary,
                )
                Spacer(Modifier.height(Tokens.Spacing.Sm))

                // 表头：字段 / 原值 / 新值 / 操作（labelSmall w600 次级文字，对齐 Flutter 表头样式）
                val headerLabelStyle = MaterialTheme.typography.labelSmall.copy(
                    fontWeight = FontWeight.W600,
                    color = LoyThemeColors.TextSecondary,
                )
                Row(verticalAlignment = Alignment.CenterVertically) {
                    Text(stringResource(R.string.proposal_submit_field_header), style = headerLabelStyle, modifier = Modifier.weight(1f))
                    Text(stringResource(R.string.proposal_submit_old_value_header), style = headerLabelStyle, modifier = Modifier.weight(1f))
                    Text(stringResource(R.string.proposal_submit_new_value_header), style = headerLabelStyle, modifier = Modifier.weight(1f))
                    Spacer(Modifier.width(Tokens.Spacing.Xxxl))
                }
                Spacer(Modifier.height(Tokens.Spacing.Xs))

                formState.fieldDrafts.forEachIndexed { index, draft ->
                    FieldDraftRow(
                        draft = draft,
                        targetType = formState.targetType,
                        fieldKeys = viewModel.fieldKeysFor(formState.targetType),
                        canDelete = formState.fieldDrafts.size > 1,
                        onFieldChange = { viewModel.setFieldDraftField(index, it) },
                        onNewValueChange = { viewModel.setFieldDraftNewValue(index, it) },
                        onDelete = { viewModel.removeFieldRow(index) },
                    )
                    Spacer(Modifier.height(Tokens.Spacing.Sm))
                }

                // 添加行按钮（对齐 Flutter TextButton.icon「添加字段」）
                TextButton(
                    onClick = { viewModel.addFieldRow() },
                ) {
                    Icon(Icons.Default.Add, contentDescription = null, modifier = Modifier.size(18.dp))
                    Spacer(Modifier.width(Tokens.Spacing.Xs))
                    Text(stringResource(R.string.proposal_submit_add_field))
                }
            }

            Spacer(Modifier.height(Tokens.Spacing.Lg))

            // ── 理由（必填，对齐 Flutter _ReasonCard）──
            FormSection(title = stringResource(R.string.proposal_submit_reason_title)) {
                // 基座输入框（B54 W1）：原先裸 M3 OutlinedTextField = 56dp 固有高度 + 自涂边框；
                // 现 12dp 圆角 + 令牌描边，多行靠 heightIn 保 120dp 书写区。
                LoyTextField(
                    value = formState.reason,
                    onValueChange = { viewModel.setReason(it) },
                    modifier = Modifier
                        .fillMaxWidth()
                        .heightIn(min = 120.dp),
                    placeholder = stringResource(R.string.proposal_submit_reason_placeholder),
                    singleLine = false,
                    maxLines = 4,
                )
            }

            Spacer(Modifier.height(Tokens.Spacing.Lg))

            // ── 来源引用（必填，对齐 Flutter _SourceRefCard）──
            FormSection(title = stringResource(R.string.proposal_submit_source_ref_title)) {
                LoyTextField(
                    value = formState.sourceRef,
                    onValueChange = { viewModel.setSourceRef(it) },
                    modifier = Modifier.fillMaxWidth(),
                    placeholder = "https://wiki.biligame.com/...",
                    singleLine = true,
                )
            }

            Spacer(Modifier.height(Tokens.Spacing.Xl))

            // ── 提交按钮（对齐 Flutter _SubmitButton：packReady 缺失禁用）──
            Button(
                onClick = { viewModel.submitProposal() },
                enabled = formState.packReady && !formState.isSubmitting,
                modifier = Modifier
                    .fillMaxWidth()
                    .height(48.dp),
                shape = RoundedCornerShape(Tokens.Radius.Pill),
                colors = ButtonDefaults.buttonColors(
                    containerColor = LoyThemeColors.Primary,
                ),
            ) {
                if (formState.isSubmitting) {
                    CircularProgressIndicator(
                        modifier = Modifier.size(20.dp),
                        color = MaterialTheme.colorScheme.onPrimary,
                        strokeWidth = 2.dp,
                    )
                    Spacer(Modifier.width(Tokens.Spacing.Sm))
                }
                Text(
                    text = if (formState.isSubmitting) stringResource(R.string.proposal_submit_submitting) else stringResource(R.string.proposal_submit_submit),
                    style = MaterialTheme.typography.bodyLarge,
                    fontWeight = FontWeight.Medium,
                )
            }

            Spacer(Modifier.height(Tokens.Spacing.Xxl))
        }
    }
}

// ── 目标信息卡（对齐 Flutter _TargetInfoCard） ──

@Composable
private fun TargetInfoCard(formState: ProposalViewModel.SubmitFormState) {
    FormSection(title = stringResource(R.string.proposal_submit_target_title)) {
        Row(verticalAlignment = Alignment.CenterVertically) {
            // 目标图标占位（技能目标：当前展示名称首字符，图标待目标实例完善 [TODO-diff编辑器]）
            Box(
                modifier = Modifier
                    .size(48.dp)
                    .clip(RoundedCornerShape(Tokens.Radius.Ctrl))
                    .background(LoyThemeColors.PrimarySoft),
                contentAlignment = Alignment.Center,
            ) {
                Text(
                    text = formState.targetName.take(1).ifBlank { stringResource(R.string.proposal_submit_skill_initial) },
                    style = MaterialTheme.typography.titleMedium,
                    fontWeight = FontWeight.Bold,
                    color = LoyThemeColors.Primary,
                )
            }
            Spacer(Modifier.width(Tokens.Spacing.Md))
            Column(modifier = Modifier.weight(1f)) {
                Text(
                    text = formState.targetName.ifBlank { stringResource(R.string.proposal_submit_target_no_name) },
                    style = MaterialTheme.typography.titleMedium,
                    fontWeight = FontWeight.W600,
                    color = LoyThemeColors.TextPrimary,
                    maxLines = 1,
                )
                Spacer(Modifier.height(Tokens.Spacing.Chip))
                Text(
                    text = if (formState.targetId.isNotBlank()) {
                        stringResource(R.string.proposal_submit_target_id_format, formState.targetType.label, formState.targetId)
                    } else {
                        stringResource(R.string.proposal_submit_target_id_dash, formState.targetType.label)
                    },
                    style = MaterialTheme.typography.bodySmall,
                    color = LoyThemeColors.TextSecondary,
                )
            }
        }
        Spacer(Modifier.height(Tokens.Spacing.Md))
        HorizontalDivider(color = LoyThemeColors.Divider, thickness = 0.5.dp)
        Spacer(Modifier.height(Tokens.Spacing.Md))
        MetaRow(label = stringResource(R.string.proposal_submit_pack_family), value = formState.packFamilyId)
        Spacer(Modifier.height(Tokens.Spacing.Xs))
        MetaRow(label = stringResource(R.string.proposal_submit_pack_version), value = formState.packVersion)
    }
}

/** 元信息键值行（对齐 Flutter _MetaRow）。 */
@Composable
private fun MetaRow(label: String, value: String) {
    Row {
        Text(
            text = "$label：",
            style = MaterialTheme.typography.bodySmall,
            color = LoyThemeColors.TextSecondary,
            modifier = Modifier.width(80.dp),
        )
        Text(
            text = value,
            style = MaterialTheme.typography.bodyMedium,
            color = LoyThemeColors.TextPrimary,
        )
    }
}

// ── 字段 diff 行（对齐 Flutter _FieldRowWidget） ──

/** 字段展示标签（pet_form 的 description 显示通用「描述」，skill 显示「技能描述」）。 */
@StringRes
private fun labelResFor(targetType: ProposalViewModel.ProposalTargetType, key: String): Int =
    if (targetType == ProposalViewModel.ProposalTargetType.PET_FORM && key == "description") {
        R.string.proposal_submit_field_pet_description
    } else {
        fieldLabelRes[key] ?: R.string.proposal_submit_select_field
    }

/** 目标类型三选 chips（对齐 Web targetOptions：精灵 / 技能 / 精灵技能池）。 */
@Composable
private fun TargetTypeChips(
    current: ProposalViewModel.ProposalTargetType,
    onSelect: (ProposalViewModel.ProposalTargetType) -> Unit,
) {
    val options = listOf(
        ProposalViewModel.ProposalTargetType.PET_FORM to R.string.proposal_submit_target_pet,
        ProposalViewModel.ProposalTargetType.SKILL to R.string.proposal_submit_target_skill,
        ProposalViewModel.ProposalTargetType.PET_FORM_SKILL to R.string.proposal_submit_target_pet_skill,
    )
    Row(
        modifier = Modifier
            .fillMaxWidth()
            .horizontalScroll(rememberScrollState()),
        horizontalArrangement = Arrangement.spacedBy(Tokens.Spacing.Sm),
    ) {
        options.forEach { (type, labelRes) ->
            val selected = type == current
            Box(
                modifier = Modifier
                    .clip(RoundedCornerShape(Tokens.Radius.Pill))
                    .background(if (selected) LoyThemeColors.Primary.copy(alpha = 0.1f) else LoyThemeColors.SurfaceSecondary)
                    .border(
                        width = 1.dp,
                        color = if (selected) LoyThemeColors.Primary else Color.Transparent,
                        shape = RoundedCornerShape(Tokens.Radius.Pill),
                    )
                    .clickable { onSelect(type) }
                    .padding(horizontal = Tokens.Spacing.Md, vertical = Tokens.Spacing.Sm),
            ) {
                Text(
                    text = stringResource(labelRes),
                    style = MaterialTheme.typography.labelMedium,
                    color = if (selected) LoyThemeColors.Primary else LoyThemeColors.TextSecondary,
                )
            }
        }
    }
}

@OptIn(ExperimentalMaterial3Api::class)
@Composable
private fun FieldDraftRow(
    draft: ProposalViewModel.FieldDraft,
    targetType: ProposalViewModel.ProposalTargetType,
    fieldKeys: List<String>,
    canDelete: Boolean,
    onFieldChange: (String) -> Unit,
    onNewValueChange: (String) -> Unit,
    onDelete: () -> Unit,
) {
    // 原值：VM 在字段选中时从目标实例推导并写入行内（此处只读展示）。
    val oldValue = draft.oldValue

    Row(verticalAlignment = Alignment.CenterVertically) {
        // 字段 Dropdown（限定非红线字段集合）
        Box(modifier = Modifier.weight(1f)) {
            ExposedDropdownMenuBox(
                expanded = false,
                onExpandedChange = {},
            ) {
                OutlinedTextField(
                    value = if (draft.field.isBlank()) stringResource(R.string.proposal_submit_select_field) else draft.field,
                    onValueChange = {},
                    readOnly = true,
                    enabled = false,
                    modifier = Modifier
                        .fillMaxWidth()
                        .menuAnchor(),
                    textStyle = MaterialTheme.typography.bodySmall,
                )
            }
            // 简化实现 [TODO-diff编辑器]：Dropdown 菜单展开需局部状态，
            // 当前用 ExposedDropdownMenu 简化；字段选择走下方横向 chips。
        }
        Spacer(Modifier.width(Tokens.Spacing.Xs))
        // 原值（只读）
        Box(
            modifier = Modifier
                .weight(1f)
                .clip(RoundedCornerShape(Tokens.Radius.Sm))
                .background(LoyThemeColors.SurfaceSecondary)
                .border(
                    width = 0.5.dp,
                    color = LoyThemeColors.Divider,
                    shape = RoundedCornerShape(Tokens.Radius.Sm),
                )
                .padding(horizontal = Tokens.Spacing.Sm, vertical = Tokens.Spacing.Sm),
        ) {
            Text(
                text = oldValue.ifBlank { "—" },
                style = MaterialTheme.typography.bodySmall,
                color = if (oldValue.isBlank()) LoyThemeColors.TextTertiary else LoyThemeColors.TextSecondary,
                maxLines = 2,
            )
        }
        Spacer(Modifier.width(Tokens.Spacing.Xs))
        // 新值输入（基座输入框，B54 W1：行内窄栏用 Sm 圆角档的 M3 形态改基座 Ctrl 档）
        Box(modifier = Modifier.weight(1f)) {
            LoyTextField(
                value = draft.newValue,
                onValueChange = onNewValueChange,
                modifier = Modifier.fillMaxWidth(),
                placeholder = stringResource(R.string.proposal_submit_new_value_placeholder),
                singleLine = true,
            )
        }
        Spacer(Modifier.width(Tokens.Spacing.Chip))
        // 删除按钮
        if (canDelete) {
            IconButton(
                onClick = onDelete,
                modifier = Modifier.size(32.dp),
            ) {
                Icon(
                    imageVector = Icons.Default.RemoveCircleOutline,
                    contentDescription = stringResource(R.string.proposal_submit_delete_row),
                    tint = LoyThemeColors.Error,
                    modifier = Modifier.size(20.dp),
                )
            }
        } else {
            Spacer(Modifier.width(Tokens.Spacing.Xxxl))
        }
    }

    // 字段选择 chips（横向滚动；集合 = 当前目标类型的契约字段集）
    Row(
        modifier = Modifier
            .fillMaxWidth()
            .horizontalScroll(rememberScrollState()),
        horizontalArrangement = Arrangement.spacedBy(Tokens.Spacing.Sm),
    ) {
        fieldKeys.forEach { key ->
            val selected = draft.field == key
            Box(
                modifier = Modifier
                    .clip(RoundedCornerShape(Tokens.Radius.Pill))
                    .background(if (selected) LoyThemeColors.Primary.copy(alpha = 0.1f) else LoyThemeColors.SurfaceSecondary)
                    .border(
                        width = 1.dp,
                        color = if (selected) LoyThemeColors.Primary else Color.Transparent,
                        shape = RoundedCornerShape(Tokens.Radius.Pill),
                    )
                    .clickable { onFieldChange(if (selected) "" else key) }
                    .padding(horizontal = Tokens.Spacing.Md, vertical = Tokens.Spacing.Xs),
            ) {
                Text(
                    text = stringResource(labelResFor(targetType, key)),
                    style = MaterialTheme.typography.labelSmall,
                    color = if (selected) LoyThemeColors.Primary else LoyThemeColors.TextSecondary,
                )
            }
        }
    }
}

/**
 * 表单分区卡片（HarmonyUtilityCard 模式：白底 16dp 圆角 + 右下中性阴影 + 0 elevation；
 * 对齐 Flutter proposal_submit_page 各分区 HarmonyUtilityCard + titleSmall 卡标题）。
 */
@Composable
private fun FormSection(
    title: String,
    content: @Composable ColumnScope.() -> Unit,
) {
    Surface(
        modifier = Modifier
            .fillMaxWidth()
            .loyCardShadow(RoundedCornerShape(Tokens.Radius.Xl)),
        shape = RoundedCornerShape(Tokens.Radius.Xl),
        color = MaterialTheme.colorScheme.surface,
    ) {
        Column(modifier = Modifier.padding(Tokens.Spacing.Lg)) {
            Text(
                text = title,
                style = MaterialTheme.typography.titleSmall,
                fontWeight = FontWeight.SemiBold,
                letterSpacing = Tokens.Text.LetterSpacing.Title,
                color = LoyThemeColors.TextPrimary,
            )
            Spacer(Modifier.height(Tokens.Spacing.Sm))
            content()
        }
    }
}
