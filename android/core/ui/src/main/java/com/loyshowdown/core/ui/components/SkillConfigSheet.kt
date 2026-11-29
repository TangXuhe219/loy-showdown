package com.loyshowdown.core.ui.components

import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.gestures.detectDragGesturesAfterLongPress
import androidx.compose.foundation.gestures.detectTapGestures
import androidx.compose.foundation.layout.ExperimentalLayoutApi
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.lazy.grid.GridCells
import androidx.compose.foundation.lazy.grid.GridItemSpan
import androidx.compose.foundation.lazy.grid.LazyVerticalGrid
import androidx.compose.foundation.lazy.grid.items
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.filled.Add
import androidx.compose.material.icons.filled.ArrowDropDown
import androidx.compose.material.icons.filled.Bolt
import androidx.compose.material.icons.filled.Check
import androidx.compose.material.icons.filled.Close
import androidx.compose.material.icons.filled.Star
import androidx.compose.material.icons.filled.Tune
import androidx.compose.material.icons.filled.WarningAmber
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.IntOffset
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import com.loyshowdown.core.data.constants.GameConstants
import com.loyshowdown.core.data.constants.SkillAssetMap
import com.loyshowdown.core.data.model.BallType
import com.loyshowdown.core.data.model.BloodlineSemantics
import com.loyshowdown.core.data.model.PetForm
import com.loyshowdown.core.data.model.PetPosition
import com.loyshowdown.core.data.model.PetPositionResult
import com.loyshowdown.core.data.model.Skill
import com.loyshowdown.core.data.model.SkillEffect
import com.loyshowdown.core.data.model.SkillGrouping
import com.loyshowdown.core.data.model.SkillGroupMode
import com.loyshowdown.core.data.model.TeamRole
import com.loyshowdown.core.data.model.TermGlossary
import com.loyshowdown.core.ui.theme.LoyThemeColors
import com.loyshowdown.core.ui.theme.Tokens
import kotlin.math.roundToInt

/**
 * 槽位技能/性格/血脉/个体值配置面板（队伍编辑用）。
 *
 * - 技能池为该精灵全部可学技能（skillsForForm 真实数据），勾选上限 4 个；
 * - 性格为 30 种标准性格（复用 Flutter 端目录，名称格式与 damage-core
 *   `parse_nature_modifier` 一致，供后续伤害计算直接消费）；
 * - 血脉为自由文本（项目无权威血脉清单，玩家自定义）；
 * - 个体值为 6 项 0-60 内部值（对齐 Flutter IndividualValues / team_draft ivHp 等）。
 *
 * 2026-08-22 对齐 Flutter TeamMemberEditor 行内编辑：
 * - 内容体提取为 [SkillConfigContent]，两种容器复用：
 *   [SkillConfigSheet]（模态底部弹层，兼容既有调用）与
 *   [SlotEditorPanel]（页面内嵌行内卡片，对齐 Flutter 点已填槽 → 行内展开）。
 *
 * 2026-09-14 弃用说明：本模态底部弹层容器**已无生产调用方**，保留仅为兼容既有引用；
 * 新代码请使用 [SlotEditorPanel]（页面内嵌行内卡片，非模态，可与页面级技能详情浮窗同屏并存）。
 * 两者共享内容体 [SkillConfigContent]，故行为一致，仅容器形态不同。
 *
 * ✅ 令牌化（L1-007）；单组件职责内聚（L2-008）
 */
@Deprecated(
    message = "模态底部弹层容器已无生产调用方；请改用 SlotEditorPanel（页面内嵌行内卡片，非模态）。",
    replaceWith = ReplaceWith("SlotEditorPanel(...)"),
)
@OptIn(ExperimentalMaterial3Api::class, ExperimentalLayoutApi::class)
@Composable
fun SkillConfigSheet(
    pet: PetForm?,
    skillPool: List<Skill>,
    selectedSkillIds: List<Int>,
    nature: String?,
    bloodline: String?,
    ivs: Map<String, Int>,
    onSkillToggle: (Int) -> Unit,
    onSkillReorder: (Int, Int) -> Unit = { _, _ -> },
    onRemoveSlotSkill: (Int) -> Unit = {},
    onNatureChange: (String?) -> Unit,
    onBloodlineChange: (String?) -> Unit,
    onIvChange: (String, Int) -> Unit,
    onChangePet: () -> Unit,
    onRemovePet: () -> Unit,
    onDismiss: () -> Unit,
    ballType: BallType? = null,
    onBallTypeChange: (BallType) -> Unit = {},
    position: PetPositionResult? = null,
    onExplainPosition: ((SlotTagRef) -> Unit)? = null,
    forms: List<PetForm>? = null,
    onSwitchForm: ((String) -> Unit)? = null,
    /**
     * 技能结构化效果拉取（skill_effects 表，P0 数据源闭环；默认空列表不展示）。
     * 由调用方经 ViewModel → PetRepository.skillEffects(skillUid) 提供。
     */
    fetchSkillEffects: suspend (String) -> List<SkillEffect> = { emptyList() },
    /**
     * 技能描述内术语弹窗的附加动作槽（2026-09-14 · p3-3，默认 null = 不追加任何动作）。
     *
     * 由宿主页注入：命中「传动」术语时渲染跳转按钮（见 [TermTransmissionAction]）；其余术语槽内不渲染。
     * 注意：本 Sheet 为模态弹层（无宿主接管技能详情），该槽仅在内置兜底详情弹窗（[SkillConfigContent]
     * 的 `localDetailSkill` 分支）生效；宿主已接管详情时（`onSkillDetailChange != null`）由宿主自行注入。
     */
    termAction: (@Composable (TermGlossary) -> Unit)? = null,
) {
    ModalBottomSheet(
        onDismissRequest = onDismiss,
        shape = RoundedCornerShape(topStart = Tokens.Radius.Xl, topEnd = Tokens.Radius.Xl),
    ) {
        Column(
            modifier = Modifier
                .fillMaxWidth()
                .verticalScroll(rememberScrollState())
                .padding(bottom = Tokens.Spacing.Xl),
        ) {
            SkillConfigContent(
                pet = pet,
                skillPool = skillPool,
                selectedSkillIds = selectedSkillIds,
                nature = nature,
                bloodline = bloodline,
                ivs = ivs,
                onSkillToggle = onSkillToggle,
                onSkillReorder = onSkillReorder,
                onRemoveSlotSkill = onRemoveSlotSkill,
                onNatureChange = onNatureChange,
                onBloodlineChange = onBloodlineChange,
                onIvChange = onIvChange,
                onChangePet = onChangePet,
                onRemovePet = onRemovePet,
                ballType = ballType,
                onBallTypeChange = onBallTypeChange,
                position = position,
                onExplainPosition = onExplainPosition,
                forms = forms,
                onSwitchForm = onSwitchForm,
                fetchSkillEffects = fetchSkillEffects,
                termAction = termAction,
            )
        }
    }
}

/**
 * 槽位行内编辑面板（对齐 Flutter TeamMemberEditor 行内卡片）。
 *
 * 非模态：页面内嵌，点已填槽时在槽位区下方展开；切换槽位重建（ValueKey）。
 * 内容与 [SkillConfigSheet] 完全一致（技能/性格/血脉/个体值）。
 */
@Composable
fun SlotEditorPanel(
    pet: PetForm?,
    skillPool: List<Skill>,
    selectedSkillIds: List<Int>,
    nature: String?,
    bloodline: String?,
    ivs: Map<String, Int>,
    onSkillToggle: (Int) -> Unit,
    onSkillReorder: (Int, Int) -> Unit = { _, _ -> },
    onRemoveSlotSkill: (Int) -> Unit = {},
    onNatureChange: (String?) -> Unit,
    onBloodlineChange: (String?) -> Unit,
    onIvChange: (String, Int) -> Unit,
    onChangePet: () -> Unit,
    onRemovePet: () -> Unit,
    ballType: BallType? = null,
    onBallTypeChange: (BallType) -> Unit = {},
    position: PetPositionResult? = null,
    onExplainPosition: ((SlotTagRef) -> Unit)? = null,
    forms: List<PetForm>? = null,
    onSwitchForm: ((String) -> Unit)? = null,
    /** 技能结构化效果拉取（P0 数据源闭环；默认空列表不展示）。 */
    fetchSkillEffects: suspend (String) -> List<SkillEffect> = { emptyList() },
    /**
     * 技能描述内术语弹窗的附加动作槽（2026-09-14 · p3-3，默认 null = 不追加任何动作）。
     * 宿主页注入：命中「传动」术语时渲染跳转按钮；仅在本面板内置兜底详情弹窗
     * （`onSkillDetailChange == null`）时生效。
     */
    termAction: (@Composable (TermGlossary) -> Unit)? = null,
    /**
     * 技能详情浮窗宿主接管回调（2026-08-27，对齐 Flutter SkillDetailPopup 页面顶部浮窗）：
     * 非 null 时由调用方在页面级渲染浮窗（点技能池/已填槽 → 传技能；开/关选择面板 → 传 null），
     * 面板内不再弹居中 AlertDialog；null 时保留面板内置弹窗兼容旧行为。
     */
    onSkillDetailChange: ((Skill?) -> Unit)? = null,
    /** 是否展示「首领血脉」选项（对齐 Flutter canHaveLeader：仅有首领形态的精灵提供）。 */
    showLeaderBloodline: Boolean = true,
    /** 技能选择器分类方式（2026-10-04 用户设置，宿主 ViewModel 从 DataStore 读取后下传；默认按习得方式）。 */
    skillGroupMode: SkillGroupMode = SkillGroupMode.LEARN_METHOD,
    /**
     * 传动模拟内嵌预览（ADR-408 AD-1，2026-11-25）：技能 tab 4 槽下方渲染折叠区。
     * null = 不渲染（触发条件「4 槽全满且任一技能传动值 > 0」由宿主 VM 判定并计算）。
     */
    transmissionPreview: TransmissionPreviewState? = null,
    /** 「打开完整传动模拟」深链出口（null = 不渲染该按钮）。 */
    onOpenTransmission: (() -> Unit)? = null,
) {
    // 技能配置卡（B54 W3）：M3 Card → LoyCard(Elevated)
    LoyCard(
        variant = LoyCardVariant.Elevated,
        shape = RoundedCornerShape(Tokens.Radius.Card),
        contentPadding = PaddingValues(0.dp),
        modifier = Modifier.fillMaxWidth(),
    ) {
        Column(
            modifier = Modifier
                .padding(vertical = Tokens.Spacing.Sm)
                .padding(bottom = Tokens.Spacing.Md),
        ) {
            SkillConfigContent(
                pet = pet,
                skillPool = skillPool,
                selectedSkillIds = selectedSkillIds,
                nature = nature,
                bloodline = bloodline,
                ivs = ivs,
                onSkillToggle = onSkillToggle,
                onSkillReorder = onSkillReorder,
                onRemoveSlotSkill = onRemoveSlotSkill,
                onNatureChange = onNatureChange,
                onBloodlineChange = onBloodlineChange,
                onIvChange = onIvChange,
                onChangePet = onChangePet,
                onRemovePet = onRemovePet,
                ballType = ballType,
                onBallTypeChange = onBallTypeChange,
                position = position,
                onExplainPosition = onExplainPosition,
                forms = forms,
                onSwitchForm = onSwitchForm,
                fetchSkillEffects = fetchSkillEffects,
                termAction = termAction,
                onSkillDetailChange = onSkillDetailChange,
                showLeaderBloodline = showLeaderBloodline,
                skillGroupMode = skillGroupMode,
                transmissionPreview = transmissionPreview,
            )
        }
    }
}

/** 编辑面板内容体（两种容器共享：模态 Sheet / 行内卡片）。 */
@OptIn(ExperimentalLayoutApi::class)
@Composable
private fun SkillConfigContent(
    pet: PetForm?,
    skillPool: List<Skill>,
    selectedSkillIds: List<Int>,
    nature: String?,
    bloodline: String?,
    ivs: Map<String, Int>,
    onSkillToggle: (Int) -> Unit,
    onSkillReorder: (Int, Int) -> Unit = { _, _ -> },
    onRemoveSlotSkill: (Int) -> Unit = {},
    onNatureChange: (String?) -> Unit,
    onBloodlineChange: (String?) -> Unit,
    onIvChange: (String, Int) -> Unit,
    onChangePet: () -> Unit,
    onRemovePet: () -> Unit,
    ballType: BallType? = null,
    onBallTypeChange: (BallType) -> Unit = {},
    position: PetPositionResult? = null,
    onExplainPosition: ((SlotTagRef) -> Unit)? = null,
    forms: List<PetForm>? = null,
    onSwitchForm: ((String) -> Unit)? = null,
    /** 技能结构化效果拉取（P0 数据源闭环；默认空列表不展示）。 */
    fetchSkillEffects: suspend (String) -> List<SkillEffect> = { emptyList() },
    /** 非 null 时技能详情由宿主页面级渲染（见 [SlotEditorPanel.onSkillDetailChange]）。 */
    onSkillDetailChange: ((Skill?) -> Unit)? = null,
    /**
     * 技能描述内术语弹窗的附加动作槽（2026-09-14 · p3-3）：透传给内置兜底详情弹窗内的
     * [TermRichText]，使「传动」术语弹窗可追加跳转动作；null = 不追加（默认）。
     */
    termAction: (@Composable (TermGlossary) -> Unit)? = null,
    /** 是否展示「首领血脉」选项（对齐 Flutter canHaveLeader）。 */
    showLeaderBloodline: Boolean = true,
    /** 技能选择器分类方式（2026-10-04；筛选标签数随模式变化 3↔4，切换时 filterIndex 重置）。 */
    skillGroupMode: SkillGroupMode = SkillGroupMode.LEARN_METHOD,
    /** 传动模拟内嵌预览（ADR-408 AD-1；null = 不渲染，触发判定在宿主 VM）。 */
    transmissionPreview: TransmissionPreviewState? = null,
) {
    // 技能选择面板 / 详情 / 筛选的 UI 局部状态（切换精灵或分类模式时重置——
    // 模式切换筛选标签数变化，旧索引会错位到别的分类）。
    var skillPanelOpen by remember(pet?.id) { mutableStateOf(false) }
    var skillFilterIndex by remember(pet?.id, skillGroupMode) { mutableStateOf(0) }
    // 宿主接管时详情经 onSkillDetailChange 上抛；仅无宿主回调（模态 Sheet 旧用法）时用内置弹窗。
    var localDetailSkill by remember(pet?.id) { mutableStateOf<Skill?>(null) }
    fun showDetail(skill: Skill?) {
        if (onSkillDetailChange != null) onSkillDetailChange(skill) else localDetailSkill = skill
    }
    // 2-tab（资质/技能；2026-11-21 用户口径：血脉并入资质 tab 顶部，原「血脉」独立 tab 撤销——
    // 血脉区仅一个 18 系 chip 流，独立成 tab 浪费一次切换；Web TeamEditPage 同批 2-tab 化，
    // CORR-GOV-004 多端收敛。默认：已带技能 → 技能 tab，否则资质 tab〔血脉在资质 tab 顶部，
    // 原「先配血脉」引导语义由 tab 内区块顺序承担：血脉→性格→个体值〕）。
    var currentTab by remember(pet?.id) {
        mutableStateOf(if (selectedSkillIds.isNotEmpty()) SkillTab.Skill else SkillTab.Qualification)
    }

    Column(
        modifier = Modifier
            .fillMaxWidth()
            .padding(horizontal = Tokens.Spacing.Md),
    ) {
        // ── 头部：精灵信息 + 定位标签（P1-4，对齐 Flutter _buildHeader）+ 更换/移除 ──
        // 2026-11-02 用户口径（ADR-254 D5）：两个动作统一为文本按钮——「更换精灵」主色、
        // 「移除精灵」危险色；不再用无标签的 ✕ 图标（槽位小头像上的叉叉同时取消）。
        Row(verticalAlignment = Alignment.CenterVertically) {
            Text(
                text = pet?.petName ?: "精灵",
                style = MaterialTheme.typography.titleMedium,
                fontWeight = FontWeight.Bold,
                modifier = Modifier.weight(1f),
            )
            TextButton(onClick = onChangePet) {
                Text("更换精灵")
            }
            TextButton(onClick = onRemovePet) {
                Text("移除精灵", color = MaterialTheme.colorScheme.error)
            }
        }
        // 形态选择（P1-3，2026-08-24 对齐 Flutter _buildFormSelector）：
        // 仅当同 petName 存在多个可配置形态（非首领）时展示 chips；单形态保持原形态名文本。
        // 切换形态 = 更换槽位 petFormId（VM switchSlotForm：清空技能 + 调整血脉 + 重载技能池）。
        val selectableForms = forms?.takeIf { it.size > 1 }
        if (selectableForms != null && onSwitchForm != null) {
            Spacer(Modifier.height(Tokens.Spacing.Xs))
            FlowRow(
                horizontalArrangement = Arrangement.spacedBy(Tokens.Spacing.Xs),
                verticalArrangement = Arrangement.spacedBy(Tokens.Spacing.Xs),
            ) {
                selectableForms.forEach { form ->
                    val label = form.formName.ifEmpty { "默认形态" }
                    val isCurrent = form.id == pet?.id
                    FormChip(
                        label = label,
                        selected = isCurrent,
                        onClick = { onSwitchForm(form.id) },
                    )
                }
            }
        } else {
            Text(
                text = pet?.formName?.ifEmpty { "普通形态" } ?: "",
                style = MaterialTheme.typography.bodySmall,
                color = MaterialTheme.colorScheme.onSurface.copy(alpha = 0.6f),
            )
        }
        // 定位标签（主定位 top2 / 联攻联防 / 倾泻），点击查看判定规则
        if (position != null && onExplainPosition != null) {
            Spacer(Modifier.height(Tokens.Spacing.Xs))
            FlowRow(
                horizontalArrangement = Arrangement.spacedBy(Tokens.Spacing.Xs),
                verticalArrangement = Arrangement.spacedBy(Tokens.Spacing.Xs),
            ) {
                position.topPositions.forEach { p ->
                    PositionTagChip(label = p.label) { onExplainPosition(SlotTagRef.Main(p)) }
                }
                position.teamRole?.let { role ->
                    PositionTagChip(label = role.label) { onExplainPosition(SlotTagRef.Role(role)) }
                }
                if (position.hasMarkClear) {
                    PositionTagChip(label = "倾泻") { onExplainPosition(SlotTagRef.MarkClear) }
                }
            }
        }

        // ── 资质/技能 2-tab 分段切换（血脉并入资质 tab，2026-11-21 用户口径；原 P2-1 对齐 Flutter
        //    TeamMemberEditor._buildTabSwitcher 的 3-tab 形态按需求契约演进） ──
        Spacer(Modifier.height(Tokens.Spacing.Md))
        SkillTabSwitcher(current = currentTab, onChange = { currentTab = it })
        Spacer(Modifier.height(Tokens.Spacing.Sm))
        when (currentTab) {
            SkillTab.Skill -> {
        // ── 技能（4 槽位有序 + 技能选择网格，2026-08-24 对齐 Flutter TeamMemberEditor._buildSkillSection） ──
        // 4 个技能槽横向排列：已选技能按序展示（点击看详情 / 长按拖拽排序 / 右上角叉移除），
        // 空槽显示「+」（点击打开下方技能选择面板）。面板含筛选标签（全部/基础/技能石/血脉）
        // + 3 列网格，选中技能填入第一个空槽（Flutter「按从1到4的顺序填补空位」语义）。
        Spacer(Modifier.height(Tokens.Spacing.Md))
        Text(
            // 空位保留（2026-08-24）：skills 含 0 空位哨兵，计数用非 0 项。
            text = "技能（${selectedSkillIds.count { it > 0 }}/4）",
            style = MaterialTheme.typography.titleSmall,
            fontWeight = FontWeight.Bold,
        )
        // 可重复携带技能提示（对齐 Flutter canDuplicateSkills 信息条：牵线魔偶家族）。
        if (pet?.canDuplicateSkills == true) {
            Spacer(Modifier.height(Tokens.Spacing.Xs))
            Row(verticalAlignment = Alignment.CenterVertically) {
                Icon(
                    imageVector = Icons.Filled.WarningAmber,
                    contentDescription = null,
                    tint = LoyThemeColors.Warning,
                    modifier = Modifier.size(14.dp),
                )
                Spacer(Modifier.width(Tokens.Spacing.Xs))
                Text(
                    text = "此精灵家族可重复携带技能",
                    style = MaterialTheme.typography.bodySmall,
                    color = LoyThemeColors.Warning,
                )
            }
        }
        Spacer(Modifier.height(Tokens.Spacing.Sm))
        // 4 槽位：按 selectedSkillIds 顺序映射（不足补 null = 空槽）。
        // 槽宽自适应（2026-08-24 复核）：固定 84dp×4+间距 24=360dp，窄屏（<392dp）会溢出；
        // 改用 BoxWithConstraints 计算槽宽 = (可用宽 - 3×间距)/4，夹在 56~84dp
        // （对齐队伍槽位 40~72 的自适应模式；Flutter 端用横向滚动容器规避溢出）。
        // 2026-08-31 性能优化：槽位映射为 O(槽位×技能池) 查找，包 remember 缓存，
        // 仅 selectedSkillIds/skillPool 变化时重算。
        val slots4 = remember(selectedSkillIds, skillPool) {
            (0 until 4).map { i ->
                // 空位保留：skills 含 0 空位哨兵，0 → 空槽（null）。
                selectedSkillIds.getOrNull(i)?.takeIf { it > 0 }?.let { sid ->
                    skillPool.firstOrNull { it.id == sid }
                }
            }
        }
        BoxWithConstraints(modifier = Modifier.fillMaxWidth()) {
            val slotSpacing = 8.dp
            val slotWidth = ((maxWidth - slotSpacing * 3) / 4).coerceIn(56.dp, 84.dp)
            Row(horizontalArrangement = Arrangement.spacedBy(slotSpacing)) {
                slots4.forEachIndexed { i, skill ->
                    SkillSlotCard(
                        skill = skill,
                        slotWidth = slotWidth,
                        slotSpacing = slotSpacing,
                        // 槽位叉：按索引移除（可重复精灵只移除一份，对齐 Flutter _removeSkill）。
                        onRemove = if (skill != null) { { onRemoveSlotSkill(i) } } else null,
                        onClick = {
                            if (skill != null) {
                                // 已填槽 → 显示技能详情浮窗（对齐 Flutter _onSlotTapped）
                                showDetail(skill)
                            } else {
                                // 空槽 → 打开技能选择浮窗，联动清除详情浮窗
                                //（对齐 Flutter onSkillPanelOpen: _skillDetailSkill = null）。
                                showDetail(null)
                                skillPanelOpen = true
                            }
                        },
                        onMove = { target ->
                            if (skill != null) onSkillReorder(i, target)
                        },
                    )
                }
            }
        }

        // ── 传动模拟内嵌卡片（ADR-408 AD-1；2026-11-28 v1.1 默认展开、无深链出口）──
        // 触发条件（4 槽全满且任一技能传动值 > 0）与引擎计算都在宿主 VM：
        // transmissionPreview 非 null 才渲染；卡片内直接显示 5 回合位置表，可收起。
        if (transmissionPreview != null) {
            Spacer(Modifier.height(Tokens.Spacing.Sm))
            TransmissionPreviewSection(state = transmissionPreview)
        }

        // ── 技能选择面板（内嵌，对齐 Flutter Overlay 浮窗：筛选标签 + 网格） ──
        if (skillPanelOpen) {
            Spacer(Modifier.height(Tokens.Spacing.Sm))
            // 分类方式（2026-10-04 用户设置）：learn_method = 全部/基础/技能石/血脉（现状）；
            // category = 全部/攻击/状态/防御/血脉（血脉单列）。分节收敛 SkillGrouping 单一实现
            //（其归桶判断走 SkillLearnMethod 兼容层，L2-011 历史修复语义不变）。
            SkillFilterBar(
                filterLabels = SkillGrouping.filterLabels(skillGroupMode),
                selectedIndex = skillFilterIndex,
                onChanged = { skillFilterIndex = it },
                onClose = {
                    // 关闭面板联动清除详情浮窗（对齐 Flutter _closeSkillPanel）。
                    skillPanelOpen = false
                    showDetail(null)
                },
            )
            // 2026-08-31 性能优化：分节为全量技能池计算，包 remember 缓存，
            // 仅分类方式 / 技能池变化时重算（原实现每次重组全量过滤）。
            val skillSections = remember(skillPool, skillGroupMode) {
                SkillGrouping.buildSections(skillPool, skillGroupMode)
            }
            // 索引 0 = 全部：分节呈现（节标题带数量，空节跳过，2026-10-04 用户需求——
            // 不用来回切标签即可看全分类）；1..n = 对应节平铺（现状行为）。
            val grouped = skillFilterIndex == 0
            val visibleSections = if (grouped) {
                skillSections.filter { it.skills.isNotEmpty() }
            } else {
                listOfNotNull(skillSections.getOrNull(skillFilterIndex - 1))
            }
            val totalSkills = visibleSections.sumOf { it.skills.size }
            if (totalSkills == 0) {
                Spacer(Modifier.height(Tokens.Spacing.Sm))
                Text(
                    text = "该分类下无技能",
                    style = MaterialTheme.typography.bodySmall,
                    color = MaterialTheme.colorScheme.onSurface.copy(alpha = 0.5f),
                )
            } else {
                LazyVerticalGrid(
                    columns = GridCells.Fixed(3),
                    contentPadding = PaddingValues(top = Tokens.Spacing.Sm),
                    horizontalArrangement = Arrangement.spacedBy(Tokens.Spacing.Sm),
                    verticalArrangement = Arrangement.spacedBy(Tokens.Spacing.Sm),
                    // 固定高度内滚动（技能可能几十个，避免把编辑面板撑到无限长）。
                    modifier = Modifier.height(200.dp),
                ) {
                    // 各节互斥去重（同 id 不跨节重复），key={it.id} 全局唯一。
                    visibleSections.forEach { section ->
                        if (grouped) {
                            item(key = "section_header_${section.id.name}", span = { GridItemSpan(maxLineSpan) }) {
                                Text(
                                    text = "${section.id.zhLabel} · ${section.skills.size}",
                                    fontSize = Tokens.Text.CaptionSize,
                                    fontWeight = FontWeight.Medium,
                                    color = MaterialTheme.colorScheme.onSurface.copy(alpha = 0.6f),
                                    modifier = Modifier.padding(top = Tokens.Spacing.Sm),
                                )
                            }
                        }
                        items(section.skills, key = { it.id }) { skill ->
                            // 满槽不禁用（对齐 Flutter：血脉替换路径在满槽时仍需可走；
                            // 非血脉满槽点击由 VM 提示「技能槽已满」）。
                            // 每次点击都展示被点技能的详情浮窗（对齐 Flutter _commitSkillChange）。
                            SkillGridCard(
                                skill = skill,
                                selected = skill.id in selectedSkillIds,
                                onClick = {
                                    onSkillToggle(skill.id)
                                    showDetail(skill)
                                },
                            )
                        }
                    }
                }
            }
        }

        // ── 技能详情弹窗（无宿主接管时的兜底渲染；宿主模式详见 SlotEditorPanel.onSkillDetailChange） ──
        localDetailSkill?.let { skill ->
            // 2026-08-25 P0 数据源闭环：技能结构化效果（skill_effects 表）按需拉取，
            // 对齐 Flutter SkillDetailPopup 效果条目（标签 + 文本）。
            var skillEffects by remember(skill.skillUid) {
                mutableStateOf<List<SkillEffect>>(emptyList())
            }
            LaunchedEffect(skill.skillUid) {
                skillEffects = fetchSkillEffects(skill.skillUid.orEmpty())
            }
            AlertDialog(
                onDismissRequest = { localDetailSkill = null },
                title = { Text(skill.name) },
                text = {
                    Column(verticalArrangement = Arrangement.spacedBy(Tokens.Spacing.Sm)) {
                        // 属性图标 + 中文名（ui.md §3.3 属性展示铁律：禁止纯文字属性标签）
                        Row(verticalAlignment = Alignment.CenterVertically) {
                            TypeIcon(
                                type = skill.type,
                                zhName = Tokens.Type.zhNames[skill.type.lowercase()] ?: skill.type,
                                size = 16.dp,
                            )
                            Spacer(Modifier.width(Tokens.Spacing.Xs))
                            Text(
                                text = "属性：${Tokens.Type.zhNames[skill.type.lowercase()] ?: skill.type} · " +
                                    "威力：${skill.powerLabel()} · " +
                                    "分类：${skill.categoryLabel()}",
                                style = MaterialTheme.typography.bodySmall,
                                color = LoyThemeColors.TextSecondary,
                            )
                        }
                        // 效果条目（P0 数据源闭环）：effectLabel 加粗前缀 + effectText
                        skillEffects.forEach { effect ->
                            Row {
                                Text(
                                    text = effect.effectLabel.ifEmpty { "效果" },
                                    style = MaterialTheme.typography.bodySmall,
                                    fontWeight = FontWeight.SemiBold,
                                    color = LoyThemeColors.TextPrimary,
                                )
                                Spacer(Modifier.width(Tokens.Spacing.Sm))
                                Text(
                                    text = effect.effectText,
                                    style = MaterialTheme.typography.bodySmall,
                                    color = LoyThemeColors.TextSecondary,
                                )
                            }
                        }
                        // 2026-08-24（数据契约缺口）：可变威力技能展示变化规则（power_description 列）
                        if (skill.powerDescription.isNotEmpty()) {
                            Text(
                                text = skill.powerDescription,
                                style = MaterialTheme.typography.bodySmall,
                                color = LoyThemeColors.TextTertiary,
                            )
                        }
                        // 技能描述（2026-09-14 · p3-2c）：改用 TermRichText 解析 `<desc_id=N>名词</>` 标记。
                        // 当前实际实现效果：命中术语表的名词渲染为主色 + 下划线、点击弹出解释弹窗；
                        // 未命中（库中无对应记录）弱化为主色半透明、不可点击；无标记时内部短路，
                        // 等价于原纯文本渲染。原实现未设 maxLines（不截断），此处保持一致。
                        // 同包（com.loyshowdown.core.ui.components），无需 import。
                        if (skill.description.isNotEmpty()) {
                            TermRichText(
                                text = skill.description,
                                // TermRichText 无独立 color 参数，颜色并入 style（原 LoyThemeColors.TextPrimary）
                                style = MaterialTheme.typography.bodyMedium.copy(color = LoyThemeColors.TextPrimary),
                                // 「传动」名词弹窗内追加跳转按钮（2026-09-14 · p3-3）：本面板内置兜底
                                // 详情弹窗无宿主页上下文，跳转动作由宿主经 [termAction] 注入；
                                // 默认 null 时不追加任何动作（保持旧行为）。
                                termAction = termAction,
                            )
                        }
                    }
                },
                confirmButton = {
                    TextButton(onClick = { localDetailSkill = null }) {
                        Text("知道了")
                    }
                },
            )
        }
            }
            SkillTab.Qualification -> {
        // ── 血脉（结构化选择，2026-08-24 对齐 Flutter TeamMemberEditor._buildBloodlineSelector；
        //     2026-11-21 用户口径：并入资质 tab 顶部，区块顺序 血脉→性格→个体值，与 Web 一致） ──
        // 18 系 ChoiceChip（图标 + 系名，含普通系）+ 首领血脉。
        // 数据契约：存储为「X系血脉」中文名，bloodlineJsonOf / parseBloodlineId / bloodIdToBloodlineName
        // 三者可 round-trip；游戏不存在「无血脉」——未设置时按形态首个系别兜底（2026-11-20 用户口径），
        // 普通系血脉（proto PBT_COMMON=1）是合法可选项，不再提供「无血脉」清除入口。
        // 原实现为自由文本输入框（P0-2）：用户手打格式不可控，跨端反查中文关键词易失败。
        Spacer(Modifier.height(Tokens.Spacing.Md))
        Text(
            text = "血脉",
            style = MaterialTheme.typography.titleSmall,
            fontWeight = FontWeight.Bold,
        )
        Spacer(Modifier.height(Tokens.Spacing.Sm))
        FlowRow(
            horizontalArrangement = Arrangement.spacedBy(Tokens.Spacing.Xs),
            verticalArrangement = Arrangement.spacedBy(Tokens.Spacing.Xs),
        ) {
            BLOODLINE_TYPE_CHOICES.forEach { (type, name) ->
                BloodlineChip(
                    label = name,
                    // 兼容两种存储形态：中文名（编辑器）与 type:<英文>（自动配队/导入）；
                    // 空 = 未设置 → 显示游戏默认（形态首个系别，2026-11-20 用户口径）。
                    selected = (bloodline?.let { BloodlineSemantics.elementOfName(it) } ?: pet?.primaryType) == type,
                    type = type,
                ) {
                    onBloodlineChange(name)
                }
            }
            // 首领血脉仅对存在首领形态的精灵提供（对齐 Flutter canHaveLeader =
            // pet.hasLeaderForm：首领形态是战斗临时进化，血脉可携带但选项不能无中生有）。
            if (showLeaderBloodline) {
                BloodlineChip(label = "首领血脉", selected = bloodline == "首领血脉") {
                    onBloodlineChange("首领血脉")
                }
            }
        }
        // ── 性格（P2-2 三段式：名字 + 加/减属性 chip，点击弹 6 属性选择；对齐 Flutter） ──
        Spacer(Modifier.height(Tokens.Spacing.Md))
        Text(
            text = "性格",
            style = MaterialTheme.typography.titleSmall,
            fontWeight = FontWeight.Bold,
        )
        Spacer(Modifier.height(Tokens.Spacing.Sm))
        // 解析当前性格：`固执 物攻+ 魔攻-` → (固执, 物攻, 魔攻)；未配置/非标准 → (无修正, null, null)。
        val (natureName, plusStat, minusStat) = nature?.let { parseNatureOption(it) }
            ?: Triple("无修正", null, null)
        var statPicker by remember(pet?.id) { mutableStateOf<NatureStatPicker?>(null) }
        Row(verticalAlignment = Alignment.CenterVertically) {
            // 性格名（仅展示，不可点击）
            Surface(
                shape = RoundedCornerShape(Tokens.Radius.Chip),
                color = LoyThemeColors.SurfaceSecondary,
            ) {
                Text(
                    text = natureName,
                    style = MaterialTheme.typography.bodySmall,
                    fontWeight = FontWeight.Bold,
                    color = LoyThemeColors.TextPrimary,
                    modifier = Modifier.padding(
                        horizontal = Tokens.Spacing.Sm,
                        vertical = Tokens.Spacing.Xs,
                    ),
                )
            }
            if (plusStat != null) {
                Spacer(Modifier.width(Tokens.Spacing.Xs))
                NatureStatChip(label = "加 $plusStat", color = LoyThemeColors.Success) {
                    statPicker = NatureStatPicker(isPlus = true, current = plusStat)
                }
            }
            if (minusStat != null) {
                Spacer(Modifier.width(Tokens.Spacing.Xs))
                NatureStatChip(label = "减 $minusStat", color = LoyThemeColors.Warning) {
                    statPicker = NatureStatPicker(isPlus = false, current = minusStat)
                }
            }
            if (plusStat == null && minusStat == null) {
                // 未配置性格：从「加属性」开始配置（对齐 Flutter 引导先配置资质）。
                Spacer(Modifier.width(Tokens.Spacing.Xs))
                TextButton(onClick = { statPicker = NatureStatPicker(isPlus = true, current = "物攻") }) {
                    Text("配置性格")
                }
            }
        }
        // 6 属性选择 Dialog（点击加/减 chip 弹出；选后按冲突规则自动配另一项）。
        statPicker?.let { picker ->
            AlertDialog(
                onDismissRequest = { statPicker = null },
                title = { Text(if (picker.isPlus) "选择加属性" else "选择减属性") },
                text = {
                    Column(verticalArrangement = Arrangement.spacedBy(Tokens.Spacing.Xs)) {
                        NATURE_STAT_NAMES.forEach { stat ->
                            Surface(
                                onClick = {
                                    applyNatureStat(
                                        isPlus = picker.isPlus,
                                        plusStat = plusStat,
                                        minusStat = minusStat,
                                        newStat = stat,
                                        onNatureChange = onNatureChange,
                                        onIvChange = onIvChange,
                                    )
                                    statPicker = null
                                },
                                shape = RoundedCornerShape(Tokens.Radius.Md),
                                color = if (stat == picker.current) LoyThemeColors.PrimarySoft
                                else MaterialTheme.colorScheme.surface,
                                modifier = Modifier.fillMaxWidth(),
                            ) {
                                Text(
                                    text = stat,
                                    style = MaterialTheme.typography.bodyMedium,
                                    color = if (stat == picker.current) LoyThemeColors.Primary
                                    else LoyThemeColors.TextPrimary,
                                    modifier = Modifier.padding(
                                        horizontal = Tokens.Spacing.Sm,
                                        vertical = Tokens.Spacing.Sm,
                                    ),
                                )
                            }
                        }
                    }
                },
                confirmButton = {
                    TextButton(onClick = { statPicker = null }) {
                        Text("取消")
                    }
                },
            )
        }

        // ── 个体值（2026-08-24 P0-3：滑条 → 7/8/9/10 档位 chips，对齐 Flutter _buildIvInputs） ──
        // 内部存储为 0-60（档位 ×6）；玩家视角 7/8/9/10。最多同时选中 3 项（上限拦截在 VM）。
        // 原实现为 0-60 连续滑条：无档位约束、无 3 项上限、可产生任意中间值（如 30），
        // 破坏对战「加点最多 3 项」规则且无法与 Flutter 档位模型 round-trip。
        Spacer(Modifier.height(Tokens.Spacing.Md))
        Text(
            text = "个体值（已选 ${ivs.values.count { it > 0 }} / 3）",
            style = MaterialTheme.typography.titleSmall,
            fontWeight = FontWeight.Bold,
        )
        Spacer(Modifier.height(Tokens.Spacing.Sm))
        Text(
            text = "点击选择数值，已选项再点击可取消。最多同时选 3 项。",
            style = MaterialTheme.typography.bodySmall,
            color = LoyThemeColors.TextSecondary,
        )
        Spacer(Modifier.height(Tokens.Spacing.Xs))
        Text(
            text = "提示：本地阵容请使用真实加点以便对战计算；分享到社区时，个体值将按所选加点自动加满。",
            style = MaterialTheme.typography.bodySmall,
            color = LoyThemeColors.Warning.copy(alpha = 0.8f),
        )
        Spacer(Modifier.height(Tokens.Spacing.Sm))
        // 全队非 0 项数（3 项上限拦截依据；在 VM updateSlotIv 中同步校验）。
        val selectedIvCount = ivs.values.count { it > 0 }
        // 左右 2 列紧凑布局（2026-08-28 对齐 Flutter _buildIvInputs：左列 速度/物攻/魔攻，
        // 右列 HP/物防/魔防），替代原 6 行纵排（节省约一半纵向空间）。
        Row(modifier = Modifier.fillMaxWidth()) {
            Column(modifier = Modifier.weight(1f)) {
                IvConfigRow(label = "速度", value = ivs["speed"] ?: 0, selectedCount = selectedIvCount) { onIvChange("speed", it) }
                IvConfigRow(label = "物攻", value = ivs["attack"] ?: 0, selectedCount = selectedIvCount) { onIvChange("attack", it) }
                IvConfigRow(label = "魔攻", value = ivs["magicAttack"] ?: 0, selectedCount = selectedIvCount) { onIvChange("magicAttack", it) }
            }
            Spacer(Modifier.width(Tokens.Spacing.Sm))
            Column(modifier = Modifier.weight(1f)) {
                IvConfigRow(label = "生命", value = ivs["hp"] ?: 0, selectedCount = selectedIvCount) { onIvChange("hp", it) }
                IvConfigRow(label = "物防", value = ivs["defense"] ?: 0, selectedCount = selectedIvCount) { onIvChange("defense", it) }
                IvConfigRow(label = "魔防", value = ivs["magicDefense"] ?: 0, selectedCount = selectedIvCount) { onIvChange("magicDefense", it) }
            }
        }
            }
        }

        // ── 咕噜球（仅"契约的形状"特性持有者；对齐 Flutter TeamMemberEditor BallSelector） ──
        // 放在 2-tab 内容下方（所有 tab 下可见，对齐 Flutter 2026-07-29 修复：
        // 避免误以为陨星虫等精灵没有球选择功能）。
        // 2026-08-24：判断收敛到 PetForm.hasBallTypeTrait 模型属性（原散落 contains 硬编码）。
        if (pet?.hasBallTypeTrait == true) {
            Spacer(Modifier.height(Tokens.Spacing.Md))
            BallSelector(
                value = ballType,
                onSelect = onBallTypeChange,
            )
        }
    }
}

/**
 * 个体值档位（玩家视角值，×6 = 内部存储值 42/48/54/60；0 = 未选中）。
 * 对齐 Flutter `_buildIvInputs` 的 `const options = [7, 8, 9, 10]`。
 */
private val IV_CHIP_VALUES = listOf(7, 8, 9, 10)

/**
 * 个体值单行配置：标签 + 4 个档位 chip（7/8/9/10）+ 当前内部值数值。
 *
 * 2026-08-24（P0-3）：原实现为 0-60 连续 Slider，现改为档位 chip：
 * - chip 显示玩家视角值（7/8/9/10），选中判断 value == chip×6（内部值）
 * - 点击已选中 chip → 传 0（取消）；点击未选中 chip → 传 chip×6
 * - 「最多 3 项」上限由 ViewModel 拦截（[selectedCount] 仅用于 UI 标题展示）
 * - 历史数据中的任意中间值（非档位）无 chip 选中，数值区仍原样展示，避免数据破坏
 *
 * @param value 内部存储值（0-60）
 * @param selectedCount 全队非 0 项数（用于标题「已选 N / 3」展示）
 */
@Composable
private fun IvConfigRow(
    label: String,
    value: Int,
    selectedCount: Int,
    onValueChange: (Int) -> Unit,
) {
    Row(
        modifier = Modifier
            .fillMaxWidth()
            .padding(vertical = Tokens.Spacing.Chip),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        Text(
            text = label,
            style = MaterialTheme.typography.bodySmall,
            modifier = Modifier.width(32.dp),
        )
        Spacer(Modifier.width(Tokens.Spacing.Xs))
        IV_CHIP_VALUES.forEach { chip ->
            val stored = chip * 6
            val isSelected = value == stored
            Surface(
                onClick = { onValueChange(if (isSelected) 0 else stored) },
                shape = RoundedCornerShape(Tokens.Radius.Chip),
                color = if (isSelected) LoyThemeColors.PrimarySoft else MaterialTheme.colorScheme.surface,
                border = BorderStroke(
                    width = 1.dp,
                    color = if (isSelected) LoyThemeColors.Primary else LoyThemeColors.Divider,
                ),
                // 每个档位 chip 用 weight(1f) 均分剩余宽度，保证 2 列布局、窄屏下
                // 4 个档位（7/8/9/10）完整显示可点，不再被挤出裁剪（对齐 Flutter 紧凑
                // Wrap + 档位 chip；原 48dp 标签 + 32dp 值文本导致第 3/4 个档位溢出）。
                modifier = Modifier.weight(1f),
            ) {
                Text(
                    text = "$chip",
                    style = MaterialTheme.typography.bodySmall,
                    fontWeight = if (isSelected) FontWeight.SemiBold else FontWeight.Normal,
                    color = if (isSelected) LoyThemeColors.Primary else LoyThemeColors.TextPrimary,
                    textAlign = androidx.compose.ui.text.style.TextAlign.Center,
                    modifier = Modifier
                        .fillMaxWidth()
                        .padding(horizontal = 0.dp, vertical = Tokens.Spacing.Xs),
                )
            }
            Spacer(Modifier.width(Tokens.Spacing.Xs))
        }
        // 当前内部值数值（历史中间值如 30 原样展示，不参与档位选中）
        Text(
            text = "$value",
            style = MaterialTheme.typography.bodySmall,
            color = LoyThemeColors.TextSecondary,
            modifier = Modifier.width(28.dp),
            textAlign = androidx.compose.ui.text.style.TextAlign.End,
        )
    }
}

/**
 * 技能槽位卡片（2026-08-24，4 槽位有序模型；2026-08-27 视觉对齐 Flutter _buildHorizontalSlot）：
 * - 填充态：技能图标在上 + 底部品牌色淡底名称带，右上角移除叉；
 *   点击看详情，长按水平拖拽排序
 * - 空槽：虚线边框 + 「+」图标（点击打开技能选择面板）
 *
 * @param slotWidth 槽宽（自适应 56~84dp，窄屏不溢出；对齐队伍槽位 40~72 模式）
 * @param slotSpacing 槽间距（拖拽换位间距 = 槽宽 + 间距）
 */
@Composable
private fun SkillSlotCard(
    skill: Skill?,
    slotWidth: Dp,
    slotSpacing: Dp,
    onRemove: (() -> Unit)?,
    onClick: () -> Unit,
    onMove: (Int) -> Unit,
) {
    val slotHeight = 56.dp
    if (skill == null) {
        // 空槽：+ 号（点击打开技能选择面板）
        Box(
            modifier = Modifier
                .size(slotWidth, slotHeight)
                .border(
                    width = 1.dp,
                    color = LoyThemeColors.Divider.copy(alpha = 0.5f),
                    shape = RoundedCornerShape(Tokens.Radius.Md),
                )
                .clip(RoundedCornerShape(Tokens.Radius.Md))
                .clickable(onClick = onClick),
            contentAlignment = Alignment.Center,
        ) {
            Icon(
                imageVector = Icons.Default.Add,
                contentDescription = "选择技能",
                tint = LoyThemeColors.TextTertiary,
                modifier = Modifier.size(24.dp),
            )
        }
    } else {
        // 填充槽：技能图标上 + 底部品牌色淡底名称带下（对齐 Flutter「图标内部区域底部上层
        // 淡蓝色底色，上方是技能名称」），长按拖拽排序。
        var dragX by remember(skill.id) { mutableStateOf(0f) }
        // 拖拽换位间距（px）= 槽宽 + 间距，提前换算（onDragEnd 闭包无 Density receiver）。
        val slotPitchPx = with(LocalDensity.current) { (slotWidth + slotSpacing).toPx() }
        Box(
            modifier = Modifier
                .size(slotWidth, slotHeight)
                .offset { IntOffset(dragX.roundToInt(), 0) }
                .border(
                    width = 1.dp,
                    color = LoyThemeColors.Divider,
                    shape = RoundedCornerShape(Tokens.Radius.Md),
                )
                .clip(RoundedCornerShape(Tokens.Radius.Md))
                .background(MaterialTheme.colorScheme.surface)
                .clickable(onClick = onClick)
                .pointerInput(skill.id) {
                    detectDragGesturesAfterLongPress(
                        onDrag = { change, dragAmount ->
                            change.consume()
                            dragX += dragAmount.x
                        },
                        onDragEnd = {
                            // 累计位移 ÷ 槽位间距 → 目标索引（对齐 Flutter 换位判定）。
                            val target = (dragX / slotPitchPx).roundToInt()
                            onMove(target)
                            dragX = 0f
                        },
                        onDragCancel = { dragX = 0f },
                    )
                },
        ) {
            Column(modifier = Modifier.fillMaxSize()) {
                // 技能图标（上部自适应区域居中）
                Box(
                    modifier = Modifier
                        .fillMaxWidth()
                        .weight(1f)
                        .padding(top = Tokens.Spacing.Chip),
                    contentAlignment = Alignment.Center,
                ) {
                    SkillIcon(
                        pinyin = SkillAssetMap.getPinyin(skill.name),
                        skillName = skill.name,
                        type = skill.type,
                        size = 32.dp,
                    )
                }
                // 底部品牌色淡底名称带（Flutter brand.withValues(alpha: 0.12)）
                Text(
                    text = skill.name,
                    maxLines = 1,
                    overflow = TextOverflow.Ellipsis,
                    textAlign = androidx.compose.ui.text.style.TextAlign.Center,
                    fontSize = Tokens.Text.TinySize,
                    fontWeight = FontWeight.SemiBold,
                    color = LoyThemeColors.TextPrimary,
                    modifier = Modifier
                        .fillMaxWidth()
                        .background(LoyThemeColors.Primary.copy(alpha = 0.12f))
                        .padding(horizontal = Tokens.Spacing.Chip, vertical = Tokens.Spacing.Micro),
                )
            }
            if (onRemove != null) {
                Box(
                    modifier = Modifier
                        .align(Alignment.TopEnd)
                        .padding(Tokens.Spacing.Chip)
                        .size(16.dp)
                        .clip(CircleShape)
                        .background(LoyThemeColors.TextTertiary)
                        // 精确命中移除叉（2026-08-27）：clickable 的最小触控目标扩展会把
                        // 16dp 叉扩大到 ~48dp，几乎盖满技能槽，导致点槽看详情误触移除。
                        .pointerInput(onRemove) {
                            detectTapGestures(onTap = { onRemove() })
                        },
                    contentAlignment = Alignment.Center,
                ) {
                    Icon(
                        imageVector = Icons.Default.Close,
                        contentDescription = "移除技能",
                        tint = Color.White,
                        modifier = Modifier.size(11.dp),
                    )
                }
            }
        }
    }
}

/**
 * 技能选择网格卡片（2026-08-27 重排对齐 Flutter SkillPoolCard 横向紧凑布局）：
 * - 左侧 40dp 技能图标区：图标 36dp + 左下角能耗角标（黑底白数字）+ 选中态左上小星
 * - 右侧：技能名（11sp 加粗）+ 属性图标 + 紧凑威力（"80"/"80+"/"状态"）
 * - 选中态：主色 8% 淡底 + 1.5dp 主色边框；不使用对勾（对齐 Flutter）
 */
@Composable
private fun SkillGridCard(
    skill: Skill,
    selected: Boolean,
    onClick: () -> Unit,
) {
    Surface(
        onClick = onClick,
        shape = RoundedCornerShape(Tokens.Radius.Md),
        color = if (selected) LoyThemeColors.Primary.copy(alpha = 0.08f)
        else MaterialTheme.colorScheme.surface.copy(alpha = 0.4f),
        border = if (selected) {
            BorderStroke(1.5.dp, LoyThemeColors.Primary)
        } else {
            BorderStroke(1.dp, LoyThemeColors.Divider)
        },
        modifier = Modifier.fillMaxWidth(),
    ) {
        Row(
            verticalAlignment = Alignment.CenterVertically,
            modifier = Modifier.padding(horizontal = Tokens.Spacing.Chip, vertical = Tokens.Spacing.Sm),
        ) {
            // 左侧：技能图标 + 能耗角标 + 选中星标
            Box(modifier = Modifier.size(40.dp)) {
                SkillIcon(
                    pinyin = SkillAssetMap.getPinyin(skill.name),
                    skillName = skill.name,
                    type = skill.type,
                    size = 36.dp,
                    modifier = Modifier.align(Alignment.TopStart).padding(Tokens.Spacing.Chip),
                )
                if (skill.cost > 0) {
                    Text(
                        text = "${skill.cost}",
                        fontSize = Tokens.Text.TinySize,
                        fontWeight = FontWeight.Bold,
                        color = Color.White,
                        modifier = Modifier
                            .align(Alignment.BottomStart)
                            .padding(Tokens.Spacing.Hairline)
                            .background(Color.Black.copy(alpha = 0.87f), RoundedCornerShape(Tokens.Radius.Sm))
                            .padding(horizontal = Tokens.Spacing.Chip),
                    )
                }
                if (selected) {
                    Icon(
                        imageVector = Icons.Filled.Star,
                        contentDescription = null,
                        tint = LoyThemeColors.Primary,
                        modifier = Modifier
                            .align(Alignment.TopEnd)
                            .size(12.dp),
                    )
                }
            }
            Spacer(Modifier.width(Tokens.Spacing.Xs))
            // 右侧：技能名 + 属性/紧凑威力行
            Column(verticalArrangement = Arrangement.Center, modifier = Modifier.weight(1f)) {
                Text(
                    text = skill.name,
                    fontSize = Tokens.Text.CaptionSecondarySize,
                    fontWeight = FontWeight.SemiBold,
                    color = LoyThemeColors.TextPrimary,
                    maxLines = 1,
                    overflow = TextOverflow.Ellipsis,
                )
                Spacer(Modifier.height(Tokens.Spacing.Chip))
                Row(verticalAlignment = Alignment.CenterVertically) {
                    TypeIcon(
                        type = skill.type,
                        zhName = Tokens.Type.zhNames[skill.type.lowercase()] ?: skill.type,
                        size = 10.dp,
                    )
                    Spacer(Modifier.width(Tokens.Spacing.Micro))
                    Text(
                        text = skill.compactPowerText(),
                        fontSize = Tokens.Text.TinySize,
                        color = LoyThemeColors.TextTertiary,
                        maxLines = 1,
                    )
                }
            }
        }
    }
}

/** 紧凑威力文本（对齐 Flutter SkillPoolCard compactPower："80"/"80+"/"状态"）。 */
private fun Skill.compactPowerText(): String = when {
    powerType == "variable" && power > 0 -> "$power+"
    power > 0 -> "$power"
    else -> "状态"
}

/** 技能分类中文名（physical/magical/defense/status → 物攻/魔攻/防御/状态）。 */
private fun Skill.categoryLabel(): String = when (category) {
    "physical" -> "物攻"
    "magical" -> "魔攻"
    "defense" -> "防御"
    else -> "状态"
}

/**
 * 技能威力显示文本（对齐 Flutter SkillPower 展示语义）：
 * - 可变威力（power_type='variable'，如"威力随 X 变化"）→ "80+"（基础值后加 +）
 * - 固定威力 / 历史数据兜底 → "80"
 * - 无威力（防御/状态技能）→ "-"
 */
private fun Skill.powerLabel(): String = when {
    powerType == "variable" && power > 0 -> "$power+"
    power > 0 -> "$power"
    else -> "-"
}

// ── P2-2 性格三段式辅助（对齐 Flutter TeamMemberEditor 性格交互） ──

/** 性格可选的 6 种属性（中文，NATURE_OPTIONS 的属性名格式）。 */
private val NATURE_STAT_NAMES = listOf("生命", "物攻", "魔攻", "物防", "魔防", "速度")

/** 性格属性选择器状态（P2-2：点击「加/减」属性 chip 弹出）。 */
private data class NatureStatPicker(val isPlus: Boolean, val current: String)

/**
 * 性格完整名解析：`固执 物攻+ 魔攻-` → (固执, 物攻, 魔攻)。
 * 非标准格式（历史/未知数据）返回 (原值, null, null)，UI 显示「无修正」并引导重新配置。
 */
private fun parseNatureOption(option: String): Triple<String, String?, String?> {
    val parts = option.split(" ").filter { it.isNotBlank() }
    return Triple(
        parts.getOrNull(0) ?: option,
        // 2026-09-02：历史存量数据（旧版阵容码导入/草稿/已保存队伍）可能存英文 stat key
        //（如「固执 attack+ magicAttack-」），归一化为中文属性名（物攻/魔攻/…），
        // 保证 chip 中文显示与 findNatureByStats 中文表（NATURE_OPTIONS）匹配，性格可正常编辑。
        parts.getOrNull(1)?.removeSuffix("+")?.let { GameConstants.statKeyToZh(it) },
        parts.getOrNull(2)?.removeSuffix("-")?.let { GameConstants.statKeyToZh(it) },
    )
}

/** 加属性冲突（加==减）时自动推断减属性（简化版，对齐 Flutter _inferOppositeDecrease）。 */
private fun inferOppositeDecrease(plus: String): String = when (plus) {
    "物攻" -> "魔攻"
    "魔攻" -> "物攻"
    "物防" -> "魔攻"
    "魔防" -> "物攻"
    else -> "物攻" // 速度/生命（简化：减物攻）
}

/** 减属性冲突（加==减）时自动推断加属性（简化版，对齐 Flutter _inferOppositeIncrease）。 */
private fun inferOppositeIncrease(minus: String): String = when (minus) {
    "物攻" -> "魔攻"
    "魔攻" -> "物攻"
    "物防" -> "魔攻"
    "魔防" -> "物攻"
    "速度" -> "生命"
    "生命" -> "速度"
    else -> "物攻"
}

/** 按 (加属性, 减属性) 在标准 30 性格中查找完整名；找不到返回 null（理论不可达，30 组合全覆盖）。 */
private fun findNatureByStats(plus: String?, minus: String?): String? {
    if (plus == null || minus == null) return null
    return GameConstants.NATURE_OPTIONS.firstOrNull { option ->
        val (_, p, m) = parseNatureOption(option)
        p == plus && m == minus
    }
}

/**
 * 应用性格属性选择（P2-2，对齐 Flutter _onNatureStatChanged(plus, minus, changedPlus)）：
 * - 仅改动用户正在编辑的一侧（点「加」只改加属性、保留原减属性；点「减」反之），
 *   避免把「另一侧」误当成自身（此前 current 只传单边导致性格组合错误）；
 * - 加/减冲突（加==减）→ 按用户改动方向自动切换另一项；
 * - 初始配置（减为空）→ 默认按加属性推断减属性；
 * - 加生命 → 自动填充个体值 生命/物防/魔防（对齐 Flutter _autoFillIvForHpNature）
 */
private fun applyNatureStat(
    isPlus: Boolean,
    plusStat: String?,
    minusStat: String?,
    newStat: String,
    onNatureChange: (String?) -> Unit,
    onIvChange: (String, Int) -> Unit,
) {
    var plus = plusStat
    var minus = minusStat
    if (isPlus) plus = newStat else minus = newStat
    if (minus == null) minus = inferOppositeDecrease(plus ?: "物攻")
    if (plus == null) plus = inferOppositeIncrease(minus ?: "物攻")
    if (plus == minus) {
        if (isPlus) minus = inferOppositeDecrease(plus) else plus = inferOppositeIncrease(minus)
    }
    val match = findNatureByStats(plus, minus) ?: return
    onNatureChange(match)
    if (plus == "生命") {
        onIvChange("hp", 60)
        onIvChange("defense", 60)
        onIvChange("magicDefense", 60)
    }
}

/** 编辑面板 2-tab 枚举（2026-11-21 用户口径：血脉并入资质 tab，原 P2-1 三-tab「血脉/资质/技能」
 *  对齐 Flutter TeamMemberEditor._EditTab 的形态按需求契约演进——Flutter 参考端冻结三义拆分，
 *  已演进功能不再构成上限。Web TeamEditPage 同批 2-tab 化，CORR-GOV-004 多端收敛）。 */
private enum class SkillTab(val label: String, val icon: ImageVector) {
    Qualification("资质", Icons.Filled.Tune),
    Skill("技能", Icons.Filled.Bolt),
}

/**
 * 血脉/资质/技能分段切换开关（P2-1，对齐 Flutter _buildTabSwitcher）：
 * 选中 tab 品牌色填充 + 反色文字；未选中透明 + 次级文字。图标 + 文字横向排列。
 */
@Composable
private fun SkillTabSwitcher(
    current: SkillTab,
    onChange: (SkillTab) -> Unit,
) {
    Row(
        modifier = Modifier
            .fillMaxWidth()
            .background(LoyThemeColors.SurfaceSecondary, RoundedCornerShape(Tokens.Radius.Md))
            .padding(Tokens.Spacing.Xs),
    ) {
        SkillTab.entries.forEach { tab ->
            val selected = current == tab
            Surface(
                onClick = { onChange(tab) },
                color = if (selected) LoyThemeColors.Primary else Color.Transparent,
                shape = RoundedCornerShape(Tokens.Radius.Sm),
                modifier = Modifier.weight(1f),
            ) {
                Row(
                    modifier = Modifier.padding(vertical = Tokens.Spacing.Sm),
                    horizontalArrangement = Arrangement.Center,
                    verticalAlignment = Alignment.CenterVertically,
                ) {
                    Icon(
                        imageVector = tab.icon,
                        contentDescription = null,
                        tint = if (selected) Color.White else LoyThemeColors.TextSecondary,
                        modifier = Modifier.size(16.dp),
                    )
                    Spacer(Modifier.width(Tokens.Spacing.Xs))
                    Text(
                        text = tab.label,
                        style = MaterialTheme.typography.bodySmall,
                        fontWeight = if (selected) FontWeight.Bold else FontWeight.Normal,
                        color = if (selected) Color.White else LoyThemeColors.TextSecondary,
                    )
                }
            }
        }
    }
}

/**
 * 形态选择 chip（P1-3，对齐 Flutter HarmonySelect 形态下拉的选中态视觉：
 * 选中态主色淡底 + 主色边框 + 主色文字）。
 */
@Composable
private fun FormChip(
    label: String,
    selected: Boolean,
    onClick: () -> Unit,
) {
    Surface(
        onClick = onClick,
        shape = RoundedCornerShape(Tokens.Radius.Chip),
        color = if (selected) LoyThemeColors.PrimarySoft else MaterialTheme.colorScheme.surface,
        border = BorderStroke(
            width = 1.dp,
            color = if (selected) LoyThemeColors.Primary else LoyThemeColors.Divider,
        ),
    ) {
        Text(
            text = label,
            style = MaterialTheme.typography.bodySmall,
            fontWeight = if (selected) FontWeight.SemiBold else FontWeight.Normal,
            color = if (selected) LoyThemeColors.Primary else LoyThemeColors.TextPrimary,
            modifier = Modifier.padding(
                horizontal = Tokens.Spacing.Sm,
                vertical = Tokens.Spacing.Micro,
            ),
        )
    }
}

/**
 * 定位标签引用（P1-4，编辑面板头部标签点击 → 生成规则说明）。
 * 由调用方（TeamEditScreen）按类别分发到 ViewModel explain* 方法。
 */
sealed interface SlotTagRef {
    /** 主定位标签（携带具体定位枚举）。 */
    data class Main(val position: PetPosition) : SlotTagRef

    /** 联攻/联防标签。 */
    data class Role(val role: TeamRole) : SlotTagRef

    /** 倾泻独立标签。 */
    data object MarkClear : SlotTagRef
}

/**
 * 定位标签 chip（主色淡底 + 主色文字，点击查看判定规则；对齐 Flutter PositionTag）。
 */
@Composable
private fun PositionTagChip(
    label: String,
    onClick: () -> Unit,
) {
    Surface(
        onClick = onClick,
        shape = RoundedCornerShape(Tokens.Radius.Chip),
        color = LoyThemeColors.PrimarySoft,
    ) {
        Text(
            text = label,
            style = MaterialTheme.typography.bodySmall,
            fontWeight = FontWeight.Medium,
            color = LoyThemeColors.Primary,
            modifier = Modifier.padding(
                horizontal = Tokens.Spacing.Sm,
                vertical = Tokens.Spacing.Chip,
            ),
        )
    }
}

/**
 * 血脉可选系别（英文系名 → 血脉中文名）。
 *
 * 2026-11-08 收敛（ADR-317）：表数据唯一来源 = Rust `lineup_code::BLOOD_TABLE`
 * （经 `BloodlineSemantics.typeChoices()` → FFI `lineupBloodTable`），本文件不再持有
 * 字面量表——原副本停在 18 号血脉，Rust 表已有 20~24（巨兽/黑魔法/异核/污染/奇异）。
 *
 * 命名口径：血脉名 = 属性中文名 +「系血脉」；存储为中文名，`parseBloodlineId` 可
 * round-trip（旧存档「石/幽灵/恶魔系血脉」由 Rust 解析器兼容）。
 * 含普通系：proto `PBT_COMMON=1` 即「普通系血脉」（游戏不存在无血脉，默认 = 首个系别）。
 * 首领血脉不在此列表（由 `showLeaderBloodline` 按形态单独控制）。
 */
private val BLOODLINE_TYPE_CHOICES: List<Pair<String, String>> by lazy {
    BloodlineSemantics.typeChoices()
}

/**
 * 性格加/减属性 chip（P2-2，对齐 Flutter _buildStatPopupButton）：
 * 加属性绿色 / 减属性警示橙，点击弹 6 属性选择 Dialog。
 */
@Composable
private fun NatureStatChip(
    label: String,
    color: Color,
    onClick: () -> Unit,
) {
    Surface(
        onClick = onClick,
        shape = RoundedCornerShape(Tokens.Radius.Chip),
        color = color.copy(alpha = 0.15f),
        border = BorderStroke(1.5.dp, color),
    ) {
        Row(
            modifier = Modifier.padding(horizontal = Tokens.Spacing.Sm, vertical = Tokens.Spacing.Xs),
            verticalAlignment = Alignment.CenterVertically,
        ) {
            Text(
                text = label,
                style = MaterialTheme.typography.bodySmall,
                fontWeight = FontWeight.SemiBold,
                color = color,
            )
            Spacer(Modifier.width(Tokens.Spacing.Chip))
            Icon(
                imageVector = Icons.Filled.ArrowDropDown,
                contentDescription = null,
                tint = color,
                modifier = Modifier.size(14.dp),
            )
        }
    }
}

/**
 * 血脉选择 chip（2026-08-24，对齐 Flutter ChoiceChip：选中态主色淡底 + 主色边框 + 主色加粗文字；
 * 系别血脉带属性图标 [TypeIcon]，首领血脉 / 无血脉无图标）。
 */
@Composable
private fun BloodlineChip(
    label: String,
    selected: Boolean,
    type: String? = null,
    onClick: () -> Unit,
) {
    Surface(
        onClick = onClick,
        shape = RoundedCornerShape(Tokens.Radius.Chip),
        color = if (selected) LoyThemeColors.PrimarySoft else MaterialTheme.colorScheme.surface,
        border = BorderStroke(
            width = 1.dp,
            color = if (selected) LoyThemeColors.Primary else LoyThemeColors.Divider,
        ),
    ) {
        Row(
            modifier = Modifier.padding(horizontal = Tokens.Spacing.Sm, vertical = Tokens.Spacing.Xs),
            verticalAlignment = Alignment.CenterVertically,
        ) {
            if (type != null) {
                TypeIcon(
                    type = type,
                    zhName = Tokens.Type.zhNames[type.lowercase()] ?: label,
                    size = 16.dp,
                )
                Spacer(Modifier.width(Tokens.Spacing.Xs))
            }
            Text(
                text = label,
                style = MaterialTheme.typography.bodySmall,
                fontWeight = if (selected) FontWeight.SemiBold else FontWeight.Normal,
                color = if (selected) LoyThemeColors.Primary else LoyThemeColors.TextPrimary,
            )
        }
    }
}
