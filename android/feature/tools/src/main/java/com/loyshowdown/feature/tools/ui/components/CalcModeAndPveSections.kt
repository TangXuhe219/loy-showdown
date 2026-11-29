package com.loyshowdown.feature.tools.ui.components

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
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.rememberScrollState
import androidx.compose.material3.Card
import androidx.compose.material3.CardDefaults
import androidx.compose.material3.DropdownMenuItem
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.ExposedDropdownMenuBox
import androidx.compose.material3.ExposedDropdownMenuDefaults
import androidx.compose.material3.FilterChip
import androidx.compose.material3.MenuAnchorType
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.unit.dp
import com.loyshowdown.core.data.model.PetForm
import com.loyshowdown.core.data.model.Skill
import com.loyshowdown.core.ui.components.LoyCard
import com.loyshowdown.core.ui.components.LoyCardVariant
import com.loyshowdown.core.ui.components.LoyFilterPill
import com.loyshowdown.core.ui.components.LoyTextField
import com.loyshowdown.core.ui.theme.LoyThemeColors
import com.loyshowdown.core.ui.theme.Tokens
import com.loyshowdown.feature.tools.R
import com.loyshowdown.feature.tools.viewmodel.DamageCalcViewModel
import androidx.compose.ui.res.stringResource
import androidx.hilt.navigation.compose.hiltViewModel
import androidx.lifecycle.compose.collectAsStateWithLifecycle

/** PVE 面板值输入框固定档宽（B25 · ADR-238：FlowRow 折行用，360dp 屏约每行 3 项，label 完整可读）。 */
private val PVE_STAT_FIELD_WIDTH = 96.dp

/**
 * 计算器档位切换行（2026-10-25 公式 v2）：简化版/专业版 + 简短介绍。
 *
 * 档位记忆 = DataStore（DamageCalcViewModel.setCalcMode 落盘）+ 云同步（批 3.5）。
 */
@Composable
fun CalcModeSwitchRow(
    calcMode: DamageCalcViewModel.DamageCalcMode,
    onModeChange: (DamageCalcViewModel.DamageCalcMode) -> Unit,
) {
    Column {
        Row(
            horizontalArrangement = Arrangement.spacedBy(Tokens.Spacing.Sm),
            verticalAlignment = Alignment.CenterVertically,
        ) {
            // 模式切换药丸（B54 W3）：裸 FilterChip（32dp/8dp）→ 基座 24dp 药丸
            LoyFilterPill(
                text = stringResource(R.string.calc_mode_simple),
                selected = calcMode == DamageCalcViewModel.DamageCalcMode.SIMPLE,
                onClick = { onModeChange(DamageCalcViewModel.DamageCalcMode.SIMPLE) },
            )
            LoyFilterPill(
                text = stringResource(R.string.calc_mode_professional),
                selected = calcMode == DamageCalcViewModel.DamageCalcMode.PROFESSIONAL,
                onClick = { onModeChange(DamageCalcViewModel.DamageCalcMode.PROFESSIONAL) },
            )
        }
        Text(
            text = stringResource(
                if (calcMode == DamageCalcViewModel.DamageCalcMode.PROFESSIONAL) {
                    R.string.calc_intro_professional
                } else {
                    R.string.calc_intro_simple
                },
            ),
            color = LoyThemeColors.TextSecondary,
            fontSize = Tokens.Text.BodySecondarySize,
            modifier = Modifier.padding(top = 2.dp),
        )
    }
}

/**
 * 单侧培养条（等级 1~60 / 突破星级 0~maxStage / 成长等级），2026-10-31 多端收敛（检查表 G-06~G-10、D-01）。
 *
 * 历史（缺陷）：原实现为「顶部两列 + `Row { OutlinedTextField(weight 1f); FlowRow(11 chips) }`」——
 * Row 先测量**无 weight** 子项，FlowRow 按「最宽一行 3 颗 chip ≈128dp」定宽后，带 weight 的等级输入框
 * 只剩 ≈30-40dp，label 与数值都放不下，只剩 M3 的 outline 空边框 ⇒ 主计算区「等级」不可调（截图实证）。
 * 现形态（对齐 Web `CultivationBar.tsx` 的字段集合与顺序）：三字段等分一行、星级走下拉（不再折 4 行）、
 * 说明行置底；培养条跟随各自侧槽位行（见 `DamageCalcScreen.SlotPanelCard`），不再有独立的两侧标题。
 *
 * 星级/成长上限常量真源 = Rust `cultivationRulesJson`（L1-018，经 VM maxBreakthroughStage / maxGrowthLevel 消费）。
 */
@Composable
fun CultivationBar(
    params: DamageCalcViewModel.CultivationParams,
    maxStage: Int,
    onLevel: (Int) -> Unit,
    onStage: (Int) -> Unit,
    onGrowth: (Int) -> Unit,
    modifier: Modifier = Modifier,
) {
    Column(modifier = modifier.fillMaxWidth()) {
        Row(
            horizontalArrangement = Arrangement.spacedBy(Tokens.Spacing.Sm),
            verticalAlignment = Alignment.CenterVertically,
        ) {
            // 培养三轴（B54 W3）：基座输入框（40dp / 令牌描边；原 56dp 让行内三列显得拥挤）
            LoyTextField(
                value = params.level.toString(),
                onValueChange = { raw -> raw.toIntOrNull()?.let(onLevel) },
                label = stringResource(R.string.calc_cultivation_level),
                modifier = Modifier.weight(1f),
                singleLine = true,
            )
            StageDropdown(
                stage = params.stage,
                maxStage = maxStage,
                onStage = onStage,
                modifier = Modifier.weight(1f),
            )
            LoyTextField(
                value = params.growthLevel.toString(),
                onValueChange = { raw -> raw.toIntOrNull()?.let(onGrowth) },
                label = stringResource(R.string.calc_growth_level),
                modifier = Modifier.weight(1f),
                singleLine = true,
            )
        }
        Text(
            text = stringResource(
                R.string.calc_cultivation_growth_note,
                params.growthLevel,
                2 * params.growthLevel,
                10 * (params.stage + 1),
            ),
            color = LoyThemeColors.TextSecondary,
            fontSize = Tokens.Text.CaptionSize,
        )
    }
}

/** 突破星级下拉（0~maxStage）：替代原 FlowRow chip 网格（11 颗 chip 在半屏列要折 4 行且末行空一格）。 */
@OptIn(ExperimentalMaterial3Api::class)
@Composable
private fun StageDropdown(
    stage: Int,
    maxStage: Int,
    onStage: (Int) -> Unit,
    modifier: Modifier = Modifier,
) {
    var expanded by remember { mutableStateOf(false) }
    ExposedDropdownMenuBox(
        expanded = expanded,
        onExpandedChange = { expanded = it },
        modifier = modifier,
    ) {
        LoyTextField(
            value = stringResource(R.string.calc_cultivation_stage_option, stage),
            onValueChange = {},
            readOnly = true,
            label = stringResource(R.string.calc_cultivation_stage),
            trailingIcon = { ExposedDropdownMenuDefaults.TrailingIcon(expanded = expanded) },
            modifier = Modifier
                // menuAnchor 新签名（与页面 FormDropdown 一致）：PrimaryNotEditable = 只读下拉
                .menuAnchor(MenuAnchorType.PrimaryNotEditable, enabled = true)
                .fillMaxWidth(),
            singleLine = true,
        )
        ExposedDropdownMenu(expanded = expanded, onDismissRequest = { expanded = false }) {
            for (s in 0..maxStage) {
                DropdownMenuItem(
                    text = { Text(stringResource(R.string.calc_cultivation_stage_option, s)) },
                    onClick = {
                        onStage(s)
                        expanded = false
                    },
                )
            }
        }
    }
}

/**
 * PVE 野怪性格推算区块（2026-10-25 公式 v2 · 专业版）。
 *
 * 录入野怪 + 我方面板值 + 多条实测观测 → Rust inferWildNature 正向枚举重放 →
 * 30 档性格兼容/排除 + 排除依据 + 矛盾自解释。逻辑全在 Core（L1-003），
 * 本组件只做录入与呈现；野怪培养假设 = 0星无培养（数据债登记）。
 */
@OptIn(ExperimentalLayoutApi::class)
@Composable
fun PveNatureInferenceSection(
    pets: List<PetForm>,
    result: DamageCalcViewModel.PveNatureResult?,
    loadSkillsForPet: suspend (String) -> List<Skill>,
    // B25 · ADR-238 波3：观测态与推算归 VM（L1-003：FFI 直调 / 观测组装 / 推断触发下沉，
    // UI 只传原始表单草稿；hiltViewModel 同 nav-entry 作用域 = 页面主 VM 实例）
    viewModel: DamageCalcViewModel,
) {
    var wildPet by remember { mutableStateOf<PetForm?>(null) }
    var wildPetQuery by remember { mutableStateOf("") }
    var wildLevel by remember { mutableStateOf("30") }
    // ADR-311 · B49：野怪类型（普通野怪 / 奇遇壳子 4 形态）。取代旧「奇遇 ×1.5 生命倍率」按钮——
    // 壳子生命由形态决定，倍率不再手填。
    var wildShellKind by remember { mutableStateOf(DamageCalcViewModel.SHELL_KIND_PLAIN) }
    var myPetQuery by remember { mutableStateOf("") }
    var myPet by remember { mutableStateOf<PetForm?>(null) }
    var myLevel by remember { mutableStateOf("60") }
    var myAtk by remember { mutableStateOf("400") }
    var myMagAtk by remember { mutableStateOf("300") }
    var myDef by remember { mutableStateOf("200") }
    var myMagDef by remember { mutableStateOf("200") }
    var mySpeed by remember { mutableStateOf("200") }
    var mySkill by remember { mutableStateOf<com.loyshowdown.core.data.model.Skill?>(null) }
    var wildSkill by remember { mutableStateOf<com.loyshowdown.core.data.model.Skill?>(null) }
    var mySkills by remember { mutableStateOf<List<com.loyshowdown.core.data.model.Skill>>(emptyList()) }
    var wildSkills by remember { mutableStateOf<List<com.loyshowdown.core.data.model.Skill>>(emptyList()) }
    var obsDamage by remember { mutableStateOf("") }
    var wildObsDamage by remember { mutableStateOf("") }
    var firstMover by remember { mutableStateOf("enemy_first") }
    var obsHp by remember { mutableStateOf("") }
    // B25 · ADR-238：技能查询框独立 query 状态（原实现 value = mySkill?.name 且仅命中才更新，
    // 导致选中后无法清空、每键跳变为首个部分匹配）；配 300ms 防抖 + 精确→前缀→包含优先级。
    var mySkillQuery by remember { mutableStateOf("") }
    var wildSkillQuery by remember { mutableStateOf("") }
    // 推算进行中标记（B25 · ADR-238 E8：原实现 result==null 且有观测即报「推断失败」，推算未返回时过早报错）
    var inferring by remember { mutableStateOf(false) }
    val vmUi by viewModel.uiState.collectAsStateWithLifecycle()
    val observations = vmUi.pveObservations

    // 选宠后懒加载其技能池（攻击技过滤）
    LaunchedEffect(myPet?.id) {
        myPet?.let { mySkills = loadSkillsForPet(it.id).filter { s -> s.category == "physical" || s.category == "magical" } }
    }
    LaunchedEffect(wildPet?.id) {
        wildPet?.let { wildSkills = loadSkillsForPet(it.id).filter { s -> s.category == "physical" || s.category == "magical" } }
    }

    // 查询防抖匹配（300ms，与速度线页面搜索同口径）：精确名 → 前缀 → 包含；
    // 新值到来取消上一次挂起（LaunchedEffect 取消语义），杜绝每键误选。
    LaunchedEffect(myPetQuery) {
        if (myPetQuery.isBlank()) return@LaunchedEffect
        kotlinx.coroutines.delay(300)
        val q = myPetQuery.trim()
        myPet = pets.firstOrNull { it.petName == q }
            ?: pets.firstOrNull { it.petName.startsWith(q) }
            ?: pets.firstOrNull { it.petName.contains(q) }
            ?: myPet
    }
    LaunchedEffect(wildPetQuery) {
        if (wildPetQuery.isBlank()) return@LaunchedEffect
        kotlinx.coroutines.delay(300)
        val q = wildPetQuery.trim()
        wildPet = pets.firstOrNull { it.petName == q }
            ?: pets.firstOrNull { it.petName.startsWith(q) }
            ?: pets.firstOrNull { it.petName.contains(q) }
            ?: wildPet
    }
    LaunchedEffect(mySkillQuery, mySkills) {
        if (mySkillQuery.isBlank()) {
            mySkill = null
            return@LaunchedEffect
        }
        kotlinx.coroutines.delay(300)
        val q = mySkillQuery.trim()
        mySkill = mySkills.firstOrNull { it.name == q }
            ?: mySkills.firstOrNull { it.name.startsWith(q) }
            ?: mySkills.firstOrNull { it.name.contains(q) }
    }
    LaunchedEffect(wildSkillQuery, wildSkills) {
        if (wildSkillQuery.isBlank()) {
            wildSkill = null
            return@LaunchedEffect
        }
        kotlinx.coroutines.delay(300)
        val q = wildSkillQuery.trim()
        wildSkill = wildSkills.firstOrNull { it.name == q }
            ?: wildSkills.firstOrNull { it.name.startsWith(q) }
            ?: wildSkills.firstOrNull { it.name.contains(q) }
    }
    // 推算结果到达 / 观测清空 → 结束进行中状态
    LaunchedEffect(result, observations.size) {
        inferring = false
    }

    // B25 · ADR-238 波3：原 typeModOf（uniffi 直调）/ skillJson / runInference（观测 JSON 组装）
    // 已下沉 DamageCalcViewModel；此处只留「录观测 + 触发推算」的表单动作。
    fun pushObservation(observationJson: String) {
        val wild = wildPet ?: return
        viewModel.addPveObservation(observationJson)
        inferring = true
        // 野怪类型同步给 VM（壳子走 inferShellNature，普通走 inferWildNature）
        viewModel.setPveShellKind(wildShellKind, wild, wildLevel.toIntOrNull() ?: 30)
    }

    // PVE 面板卡（B54 W3）：M3 Card + 自定底 → LoyCard（containerColor 覆盖为 secondary 面板底）
    LoyCard(
        variant = LoyCardVariant.Elevated,
        containerColor = LoyThemeColors.SurfaceSecondary,
        contentPadding = PaddingValues(Tokens.Spacing.Md),
        modifier = Modifier.fillMaxWidth(),
    ) {
        Column(
            verticalArrangement = Arrangement.spacedBy(Tokens.Spacing.Sm),
        ) {
            Text(
                text = stringResource(R.string.pve_panel_title),
                fontSize = Tokens.Text.H3Size,
                color = LoyThemeColors.TextPrimary,
            )
            Text(
                text = stringResource(R.string.pve_stage0_note),
                fontSize = Tokens.Text.CaptionSize,
                color = LoyThemeColors.TextSecondary,
            )

            // 精灵选择（名字过滤 + 精确点击选中）
            Row(horizontalArrangement = Arrangement.spacedBy(Tokens.Spacing.Md)) {
                Column(Modifier.weight(1f)) {
                    Text(stringResource(R.string.pve_my_pet), fontSize = Tokens.Text.BodySecondarySize, color = LoyThemeColors.TextSecondary)
                    LoyTextField(
                        value = myPetQuery,
                        onValueChange = { raw ->
                            myPetQuery = raw
                            if (raw.isNotBlank()) myPet = pets.firstOrNull { it.petName.contains(raw) } ?: myPet
                        },
                        label = stringResource(R.string.pve_select_pet),
                        singleLine = true,
                        modifier = Modifier.fillMaxWidth(),
                    )
                    Text(
                        text = myPet?.petName ?: stringResource(R.string.pve_no_pet_selected),
                        fontSize = Tokens.Text.CaptionSize,
                        color = if (myPet != null) LoyThemeColors.Primary else LoyThemeColors.TextSecondary,
                    )
                }
                Column(Modifier.weight(1f)) {
                    Text(stringResource(R.string.pve_wild_pet), fontSize = Tokens.Text.BodySecondarySize, color = LoyThemeColors.TextSecondary)
                    LoyTextField(
                        value = wildPetQuery,
                        onValueChange = { raw ->
                            wildPetQuery = raw
                            if (raw.isNotBlank()) wildPet = pets.firstOrNull { it.petName.contains(raw) } ?: wildPet
                        },
                        label = stringResource(R.string.pve_select_pet),
                        singleLine = true,
                        modifier = Modifier.fillMaxWidth(),
                    )
                    Text(
                        text = wildPet?.petName ?: stringResource(R.string.pve_no_pet_selected),
                        fontSize = Tokens.Text.CaptionSize,
                        color = if (wildPet != null) LoyThemeColors.Primary else LoyThemeColors.TextSecondary,
                    )
                }
            }

            // 我方等级 + 面板值（B25 · ADR-238：7 个输入框原挤一行 weight(1f) 各 ≈45dp，
            // label 不可读；改 FlowRow 固定档宽自动折行）
            FlowRow(
                horizontalArrangement = Arrangement.spacedBy(Tokens.Spacing.Sm),
                verticalArrangement = Arrangement.spacedBy(Tokens.Spacing.Xs),
            ) {
                // 8 个数值/等级输入（B54 W3：基座 40dp；固定档宽 + FlowRow 折行不变）
                LoyTextField(value = myLevel, onValueChange = { myLevel = it }, label = stringResource(R.string.pve_my_level), singleLine = true, modifier = Modifier.width(PVE_STAT_FIELD_WIDTH))
                LoyTextField(value = myAtk, onValueChange = { myAtk = it }, label = stringResource(R.string.pve_stat_atk), singleLine = true, modifier = Modifier.width(PVE_STAT_FIELD_WIDTH))
                LoyTextField(value = myMagAtk, onValueChange = { myMagAtk = it }, label = stringResource(R.string.pve_stat_mag_atk), singleLine = true, modifier = Modifier.width(PVE_STAT_FIELD_WIDTH))
                LoyTextField(value = myDef, onValueChange = { myDef = it }, label = stringResource(R.string.pve_stat_def), singleLine = true, modifier = Modifier.width(PVE_STAT_FIELD_WIDTH))
                LoyTextField(value = myMagDef, onValueChange = { myMagDef = it }, label = stringResource(R.string.pve_stat_mag_def), singleLine = true, modifier = Modifier.width(PVE_STAT_FIELD_WIDTH))
                LoyTextField(value = mySpeed, onValueChange = { mySpeed = it }, label = stringResource(R.string.pve_stat_speed), singleLine = true, modifier = Modifier.width(PVE_STAT_FIELD_WIDTH))
                LoyTextField(value = wildLevel, onValueChange = { wildLevel = it }, label = stringResource(R.string.pve_wild_level), singleLine = true, modifier = Modifier.width(PVE_STAT_FIELD_WIDTH))
                // 野怪类型（ADR-311 · B49）：普通 = 0 星无培养口径；其余 4 值 = 奇遇壳子。
                ShellKindSelector(
                    value = wildShellKind,
                    onChange = { kind ->
                        wildShellKind = kind
                        wildPet?.let { viewModel.setPveShellKind(kind, it, wildLevel.toIntOrNull() ?: 30) }
                    },
                )
            }

            // 观测①：我方打野怪
            Text(stringResource(R.string.pve_obs_our_attack), fontSize = Tokens.Text.BodySize, color = LoyThemeColors.TextPrimary)
            Row(horizontalArrangement = Arrangement.spacedBy(Tokens.Spacing.Sm), verticalAlignment = Alignment.CenterVertically) {
                LoyTextField(
                    value = mySkillQuery,
                    onValueChange = { mySkillQuery = it },
                    label = stringResource(R.string.pve_select_skill),
                    singleLine = true,
                    modifier = Modifier.weight(2f),
                )
                LoyTextField(value = obsDamage, onValueChange = { obsDamage = it }, label = stringResource(R.string.pve_observed_damage), singleLine = true, modifier = Modifier.weight(1f))
                OutlinedButton(
                    onClick = {
                        val skill = mySkill ?: return@OutlinedButton
                        val dmg = obsDamage.toIntOrNull() ?: return@OutlinedButton
                        val me = myPet ?: return@OutlinedButton
                        pushObservation(
                            viewModel.buildOurSkillDamageObservation(
                                ourLevel = myLevel.toIntOrNull() ?: 60,
                                offensiveStat = if (skill.category == "magical") myMagAtk.toIntOrNull() ?: 0 else myAtk.toIntOrNull() ?: 0,
                                skill = skill,
                                sameType = skill.type == me.primaryType || skill.type == me.secondaryType,
                                defender = wildPet,
                                observedDamage = dmg,
                            ),
                        )
                        obsDamage = ""
                    },
                    enabled = mySkill != null && obsDamage.toIntOrNull() != null && wildPet != null,
                ) { Text(stringResource(R.string.pve_add_obs)) }
            }
            // B25 · ADR-238：字段不再直显命中名（query 可编辑可清空），命中结果以小字提示
            if (mySkill != null) {
                Text(
                    text = stringResource(R.string.pve_skill_matched, mySkill?.name.orEmpty()),
                    fontSize = Tokens.Text.CaptionSize,
                    color = LoyThemeColors.Primary,
                )
            }

            // 观测②：野怪打我方
            Text(stringResource(R.string.pve_obs_wild_attack), fontSize = Tokens.Text.BodySize, color = LoyThemeColors.TextPrimary)
            Row(horizontalArrangement = Arrangement.spacedBy(Tokens.Spacing.Sm), verticalAlignment = Alignment.CenterVertically) {
                LoyTextField(
                    value = wildSkillQuery,
                    onValueChange = { wildSkillQuery = it },
                    label = stringResource(R.string.pve_select_skill),
                    singleLine = true,
                    modifier = Modifier.weight(2f),
                )
                LoyTextField(value = wildObsDamage, onValueChange = { wildObsDamage = it }, label = stringResource(R.string.pve_observed_damage), singleLine = true, modifier = Modifier.weight(1f))
                OutlinedButton(
                    onClick = {
                        val skill = wildSkill ?: return@OutlinedButton
                        val dmg = wildObsDamage.toIntOrNull() ?: return@OutlinedButton
                        val wp = wildPet ?: return@OutlinedButton
                        pushObservation(
                            viewModel.buildWildSkillDamageObservation(
                                ourDefensiveStat = if (skill.category == "magical") myMagDef.toIntOrNull() ?: 0 else myDef.toIntOrNull() ?: 0,
                                skill = skill,
                                sameType = skill.type == wp.primaryType || skill.type == wp.secondaryType,
                                defender = myPet,
                                observedDamage = dmg,
                            ),
                        )
                        wildObsDamage = ""
                    },
                    enabled = wildSkill != null && wildObsDamage.toIntOrNull() != null && wildPet != null,
                ) { Text(stringResource(R.string.pve_add_obs)) }
            }
            // B25 · ADR-238：同观测①，命中结果以小字提示
            if (wildSkill != null) {
                Text(
                    text = stringResource(R.string.pve_skill_matched, wildSkill?.name.orEmpty()),
                    fontSize = Tokens.Text.CaptionSize,
                    color = LoyThemeColors.Primary,
                )
            }

            // 观测③先手 / ④血量（B25 · ADR-238：原 2 chip + 按钮 + 输入框 + 挤一行必然溢出，拆两行）
            Row(horizontalArrangement = Arrangement.spacedBy(Tokens.Spacing.Sm), verticalAlignment = Alignment.CenterVertically) {
                // 先手药丸（B54 W3）：裸 FilterChip → 基座
                LoyFilterPill(
                    text = stringResource(R.string.pve_enemy_first),
                    selected = firstMover == "enemy_first",
                    onClick = { firstMover = "enemy_first" },
                )
                LoyFilterPill(
                    text = stringResource(R.string.pve_our_first),
                    selected = firstMover == "our_first",
                    onClick = { firstMover = "our_first" },
                )
                OutlinedButton(
                    onClick = {
                        pushObservation(
                            viewModel.buildSpeedOrderingObservation(
                                ourSpeed = mySpeed.toIntOrNull() ?: 0,
                                ordering = firstMover,
                            ),
                        )
                    },
                    enabled = wildPet != null,
                ) { Text(stringResource(R.string.pve_add_obs)) }
            }
            Row(horizontalArrangement = Arrangement.spacedBy(Tokens.Spacing.Sm), verticalAlignment = Alignment.CenterVertically) {
                LoyTextField(value = obsHp, onValueChange = { obsHp = it }, label = stringResource(R.string.pve_obs_hp), singleLine = true, modifier = Modifier.weight(1f))
                OutlinedButton(
                    onClick = {
                        val hp = obsHp.toIntOrNull() ?: return@OutlinedButton
                        pushObservation(viewModel.buildWildHpObservation(hp))
                        obsHp = ""
                    },
                    enabled = wildPet != null && obsHp.toIntOrNull() != null,
                ) { Text(stringResource(R.string.pve_add_obs)) }
            }

            // 已录观测 chips（点击移除并重推）
            if (observations.isNotEmpty()) {
                Row(horizontalArrangement = Arrangement.spacedBy(Tokens.Spacing.Xs), modifier = Modifier.fillMaxWidth().horizontalScroll(rememberScrollState())) {
                    observations.forEachIndexed { index, _ ->
                    // 观测序号药丸（B54 W3）：点移除
                    LoyFilterPill(
                        text = "#$index",
                        selected = false,
                        onClick = {
                            inferring = wildPet != null
                            viewModel.removePveObservation(index, wildPet, wildLevel.toIntOrNull() ?: 30)
                        },
                    )
                    }
                }
            }

            // 结果
            if (result != null) {
                val compatible = result.verdicts.filter { it.compatible && it.increased != null && it.decreased != null }
                val excluded = result.verdicts.filter { !it.compatible }
                Text(
                    text = stringResource(R.string.pve_compatible_count, compatible.size, compatible.size + excluded.size),
                    fontSize = Tokens.Text.BodySize,
                    color = if (compatible.isNotEmpty()) LoyThemeColors.Primary else LoyThemeColors.Error,
                )
                result.diagnostics.forEach { Text(it, fontSize = Tokens.Text.CaptionSize, color = LoyThemeColors.Error) }
                if (observations.isNotEmpty()) {
                    // 兼容性格（名称 = 增减维中文）
                    Row(horizontalArrangement = Arrangement.spacedBy(Tokens.Spacing.Xs), modifier = Modifier.fillMaxWidth().horizontalScroll(rememberScrollState())) {
                        compatible.forEach { v ->
                            LoyFilterPill(text = natureZh(v.increased, v.decreased), selected = true, onClick = {})
                        }
                    }
                    if (result.unconstrained.isNotEmpty() && compatible.isNotEmpty()) {
                        Text(
                            text = stringResource(R.string.pve_unconstrained_hint, result.unconstrained.joinToString("、") { statZh(it) }),
                            fontSize = Tokens.Text.CaptionSize,
                            color = LoyThemeColors.TextSecondary,
                        )
                    }
                }
                // 真值标签（ADR-311 §2.5）：算过之后才出现，可选；只记录、绝不回灌推断。
                ActualNatureLabelSection(
                    onSubmit = { up, down, source ->
                        viewModel.setPveActualNature(
                            DamageCalcViewModel.PveActualNature(up, down, source),
                            wildPet,
                            wildLevel.toIntOrNull() ?: 30,
                        )
                    },
                )
            } else if (observations.isNotEmpty()) {
                // B25 · ADR-238：推算进行中先提示等待，不再过早报「推断失败」（推算异步，result 尚未返回 ≠ 失败）
                if (inferring) {
                    Text(stringResource(R.string.pve_inferring), fontSize = Tokens.Text.CaptionSize, color = LoyThemeColors.TextSecondary)
                } else {
                    Text(stringResource(R.string.pve_infer_failed), fontSize = Tokens.Text.CaptionSize, color = LoyThemeColors.Error)
                }
            } else {
                Text(stringResource(R.string.pve_empty_hint), fontSize = Tokens.Text.CaptionSize, color = LoyThemeColors.TextSecondary)
            }
        }
    }
}

/** wasm 侧属性名（snake_case）→ 中文。 */
private fun statZh(stat: String): String = when (stat) {
    "hp" -> "生命"; "attack" -> "物攻"; "magic_attack" -> "魔攻"
    "defense" -> "物防"; "magic_defense" -> "魔防"; "speed" -> "速度"; else -> stat
}

/** 性格显示（增↑减↓）。 */
private fun natureZh(increased: String?, decreased: String?): String =
    if (increased == null || decreased == null) "无修正" else "${statZh(increased)}↑${statZh(decreased)}↓"

/**
 * 野怪类型选择器（ADR-311 · B49·）。
 *
 * 取值与 Web `SHELL_KIND_OPTIONS` 同序同义：`普通` = 普通野怪（`inferWildNature`），
 * `常规 / 污染 / 奇异 / 异色` = 奇遇壳子（`inferShellNature`，生命由形态决定）。
 *
 * 用 chip 而非下拉：取值只有 5 个且切换即时重算，展开成本高于收益。
 */
@Composable
private fun ShellKindSelector(value: String, onChange: (String) -> Unit) {
    Row(
        horizontalArrangement = Arrangement.spacedBy(Tokens.Spacing.Xs),
        verticalAlignment = Alignment.CenterVertically,
        modifier = Modifier.horizontalScroll(rememberScrollState()),
    ) {
        DamageCalcViewModel.SHELL_KIND_OPTIONS.forEach { kind ->
            LoyFilterPill(
                text = kind,
                selected = value == kind,
                onClick = { onChange(kind) },
            )
        }
    }
}

/**
 * 「实机确认的性格」录入（ADR-311 §2.5 真值标签 · B49-b）。
 *
 * 三条防污染铁律：
 * 1. **只记录，绝不回灌推断**——不进 observations、不触发重算；
 * 2. **初始必为空**——不从推算结果预填；默认选中模型建议值会造出「永远正确」的假标签；
 * 3. 记录**来源**（游戏内看到 / 我的判断）与「是否看过结果才填」（锚定降权依据）。
 */
@Composable
private fun ActualNatureLabelSection(
    onSubmit: (increased: String, decreased: String?, source: String) -> Unit,
) {
    var up by remember { mutableStateOf<String?>(null) }
    var down by remember { mutableStateOf<String?>(null) }
    var source by remember { mutableStateOf("in_game") }
    val stats = listOf("hp", "attack", "magic_attack", "defense", "magic_defense", "speed")

    Column(verticalArrangement = Arrangement.spacedBy(Tokens.Spacing.Xs)) {
        Text(
            text = stringResource(R.string.pve_actual_nature_title),
            fontSize = Tokens.Text.BodySize,
            color = LoyThemeColors.TextPrimary,
        )
        Text(
            text = stringResource(R.string.pve_actual_nature_note),
            fontSize = Tokens.Text.CaptionSize,
            color = LoyThemeColors.TextSecondary,
        )
        Text(
            text = if (up == null) stringResource(R.string.pve_actual_nature_unset)
            else "${statZh(up!!)}↑${down?.let { "${statZh(it)}↓" } ?: ""}",
            fontSize = Tokens.Text.BodySize,
            color = LoyThemeColors.TextPrimary,
        )
        // 提升维（必选）
        Row(horizontalArrangement = Arrangement.spacedBy(Tokens.Spacing.Xs), modifier = Modifier.horizontalScroll(rememberScrollState())) {
            stats.forEach { st ->
                LoyFilterPill(text = statZh(st), selected = up == st, onClick = { up = st; if (down == st) down = null })
            }
        }
        // 降低维（可留空）
        Row(horizontalArrangement = Arrangement.spacedBy(Tokens.Spacing.Xs), modifier = Modifier.horizontalScroll(rememberScrollState())) {
            stats.forEach { st ->
                LoyFilterPill(text = statZh(st), selected = down == st, onClick = { down = if (down == st) null else st; if (up == st) up = null })
            }
        }
        // 来源
        Row(horizontalArrangement = Arrangement.spacedBy(Tokens.Spacing.Xs)) {
            listOf("in_game" to R.string.pve_actual_nature_in_game, "user_guess" to R.string.pve_actual_nature_guess).forEach { (key, res) ->
                LoyFilterPill(text = stringResource(res), selected = source == key, onClick = { source = key })
            }
            OutlinedButton(
                onClick = { up?.let { onSubmit(it, down, source) } },
                enabled = up != null,
            ) { Text(stringResource(R.string.pve_actual_nature_submit)) }
        }
    }
}
