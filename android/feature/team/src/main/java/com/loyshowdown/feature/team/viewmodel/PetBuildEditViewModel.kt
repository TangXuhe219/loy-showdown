package com.loyshowdown.feature.team.viewmodel

import androidx.lifecycle.ViewModel
import androidx.lifecycle.viewModelScope
import android.app.Application
import android.content.Context
import android.util.Log
import com.google.gson.Gson
import com.google.gson.JsonObject
import com.loyshowdown.core.data.SettingsDataStore
import com.loyshowdown.core.data.model.BallType
import com.loyshowdown.core.data.model.BloodlineSemantics
import com.loyshowdown.core.data.model.PetBuild
import com.loyshowdown.core.data.model.PetForm
import com.loyshowdown.core.data.model.Skill
import com.loyshowdown.core.data.model.SkillGroupMode
import com.loyshowdown.core.data.model.SkillLearnMethod
import com.loyshowdown.core.data.repository.AuthRepository
import com.loyshowdown.core.data.repository.PetBuildRepository
import com.loyshowdown.core.data.repository.PetRepository
import com.loyshowdown.core.data.repository.SocialRepository
import dagger.hilt.android.lifecycle.HiltViewModel
import javax.inject.Inject
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.debounce
import kotlinx.coroutines.launch

/**
 * 精灵配置编辑 ViewModel。
 *
 * 管理新建/编辑精灵配置的完整流程：选精灵、性格、技能、血脉、标签等。
 *
 * 发布链路（2026-09-01 接入，对齐 Flutter pet_build_edit_page._onSave 公开分支）：
 * - 私有模式：仅保存到本地
 * - 公开模式：保存到本地 + 发布/更新到精灵配置广场（POST/PUT /social/pet-builds）
 * - 未登录时弹登录引导对话框并中止保存（不落本地，避免「本地已保存但广场同步失败」歧义）
 * - 已发布配置切回私有：保留 sharedBuildId（方便后续重新发布）
 *
 * ✅ 符合 L2-007（StateFlow 单向数据流）
 * ✅ 符合 L2-015~018（Kotlin 编码：ViewModel + StateFlow、非阻塞协程）
 */
@HiltViewModel
class PetBuildEditViewModel @Inject constructor(
    private val application: Application,
    private val petRepository: PetRepository,
    private val buildRepository: PetBuildRepository,
    private val authRepository: AuthRepository,
    private val socialRepository: SocialRepository,
    /** ADR-186 v1.1：保存/删除后自动跨端同步（拉取合并 + 上传），页面无同步按钮。 */
    private val petBuildSyncRepository: com.loyshowdown.core.data.repository.PetBuildSyncRepository,
) : ViewModel() {

    data class UiState(
        val isLoading: Boolean = true,
        val isNew: Boolean = true,
        val buildId: String = "",
        val allPets: List<PetForm> = emptyList(),
        val selectedPet: PetForm? = null,
        /**
         * 当前精灵的可切换形态（B4-8 形态切换，对齐 Web selectableFormEntries：
         * 同 familyId 全部形态、**排除首领形态**——首领形态是战斗内临时进化，不能在配置阶段直接携带）。
         * 空列表 = 单形态精灵，UI 不显示形态下拉。
         */
        val selectableForms: List<PetForm> = emptyList(),
        /** 本地已保存配置列表（B4-8「使用已有配置回灌」数据源，BuildPickerSheet 消费）。 */
        val savedBuilds: List<PetBuild> = emptyList(),
        val petSkillPool: List<Skill> = emptyList(),
        /** 技能选择器分类方式（2026-10-04 用户设置；SkillPickerDialog 消费）。 */
        val skillGroupMode: SkillGroupMode = SkillGroupMode.LEARN_METHOD,
        val selectedSkills: List<Skill?> = listOf(null, null, null, null),
        val selectedNature: String = "无修正",
        val selectedBloodline: String = "",
        /**
         * 选中的咕噜球类型（"契约的形状"特性持有者可选；null = 未指定）。
         *
         * 对齐 Flutter PetBuild.ballType。存 PetBuild 时转为 BallType.name 字符串。
         */
        val selectedBallType: BallType? = null,
        val selectedTags: List<String> = emptyList(),
        val description: String = "",
        /**
         * 个体值（引擎内部存储值 0-60：0 未选，42/48/54/60 对应用户视角 7/8/9/10 ×6；
         * 档位换算统一走 GameConstants.ivToStored / ivToUserView，对齐 Flutter IvSelector）。
         */
        val ivHp: Int = 0,
        val ivAttack: Int = 0,
        val ivMagicAttack: Int = 0,
        val ivDefense: Int = 0,
        val ivMagicDefense: Int = 0,
        val ivSpeed: Int = 0,
        /** 单次提示（Snackbar/Toast），UI 展示后调用 [consumeToast] 清空。 */
        val toastMessage: String? = null,
        /**
         * 编辑模式下已发布配置的 shared_build_id（null = 未发布/新建）。
         *
         * loadBuild 从本地 PetBuild 读回，保存时透传（已发布切私有保留），
         * 公开模式保存时以此判断走 PUT（更新）还是 POST（新发布）。
         */
        val existingSharedBuildId: String? = null,
        /** 保存/发布进行中（保存按钮 loading + 禁用，防重复提交，对齐 TeamEdit isSaving）。 */
        val isSaving: Boolean = false,
        /** 保存/发布完成事件：UI 监听到后 pop 返回列表页（对齐 Flutter _onSave 完成后 Navigator.pop）。 */
        val saveCompleted: Boolean = false,
        /** 公开模式未登录 → 弹登录引导对话框（「去登录」跳 login 路由并中止保存）。 */
        val showLoginGuideDialog: Boolean = false,
        /**
         * 编辑模式下本地配置的 is_shared（null = 新建/未加载）。
         *
         * UI 初始化模式横幅用（对齐 Flutter _isSharedMode = widget.build?.isShared ?? false），
         * 避免编辑已发布配置时横幅误显私有。
         */
        val initialIsShared: Boolean? = null,
    )

    private val _uiState = MutableStateFlow(UiState())
    val uiState: StateFlow<UiState> = _uiState.asStateFlow()

    // ── B4-8 编辑草稿（对齐 Web loy.build_draft.v1 语义：本地键值存储、不入云、保存成功清除）──
    // 形态差异（登记，CORR-GOV-004）：Web 的草稿因页面卸载而存在（还原仅限「传动模拟页返回」）；
    // Android ViewModel 跨路由存活（传动返回本就不丢状态），故 Android 的草稿价值 =
    // 进程回收 / 误触返回后的恢复——恢复条件比 Web 宽（草稿比 DB updatedAt 新才生效，L1-019 显式时间戳）。
    private val draftPrefs by lazy {
        application.getSharedPreferences(DRAFT_PREFS, Context.MODE_PRIVATE)
    }
    /** 草稿自动落盘开关：loadBuild 完成前置 false，防止把 DB 载入过程写进草稿。 */
    @Volatile
    private var draftCaptureEnabled = false

    init {
        loadInitialData()
        // 技能选择器分类方式（2026-10-04 用户设置；DataStore 变化即时反映到技能选择弹窗）。
        viewModelScope.launch {
            SettingsDataStore.skillGroupModeFlow(application).collect { stored ->
                _uiState.value = _uiState.value.copy(skillGroupMode = SkillGroupMode.fromStored(stored))
            }
        }
        // B4-8：本地已保存配置列表（「使用已有配置回灌」数据源）。
        viewModelScope.launch {
            _uiState.value = _uiState.value.copy(
                savedBuilds = runCatching { buildRepository.getAll() }.getOrDefault(emptyList()),
            )
        }
        // B4-8：编辑过程草稿自动落盘（防抖 400ms；isSaving/saveCompleted 中不打点）。
        @OptIn(kotlinx.coroutines.FlowPreview::class)
        viewModelScope.launch {
            _uiState
                .debounce { if (it.isSaving || it.saveCompleted) 1_000 else 400 }
                .collect { state ->
                    if (draftCaptureEnabled && !state.isSaving && !state.saveCompleted) {
                        persistDraft(state)
                    }
                }
        }
    }

    /** 加载初始数据（全量精灵列表）。 */
    private fun loadInitialData() {
        viewModelScope.launch {
            try {
                petRepository.initialize()
                val pets = petRepository.getAllPets()
                _uiState.value = _uiState.value.copy(
                    allPets = pets,
                    isLoading = false,
                )
            } catch (_: Exception) {
                _uiState.value = _uiState.value.copy(isLoading = false)
            }
        }
    }

    /** 加载配置（编辑模式）或初始化（新建模式）。B4-8：载入后探测本地草稿（比 DB 新则恢复）。 */
    fun loadBuild(buildId: String) {
        if (buildId == "new") {
            _uiState.value = _uiState.value.copy(
                isNew = true,
                buildId = buildRepository.generateId(),
            )
            // 新建模式：草稿键固定「new」（Web sessionKey=new:<petId> 同义；Android 新建期 pet 可后选）。
            restoreDraftIfNewer(DRAFT_KEY_NEW, dbUpdatedAt = 0L)
            draftCaptureEnabled = true
            return
        }
        viewModelScope.launch {
            val build = buildRepository.getById(buildId) ?: return@launch
            _uiState.value = _uiState.value.copy(
                isNew = false,
                buildId = build.id,
                selectedNature = build.nature,
                selectedBloodline = build.bloodline,
                selectedBallType = build.ballType?.let { name ->
                    // BallType.name 字符串 → 枚举（未知值兜底 null = 未指定）。
                    BallType.entries.firstOrNull { it.name == name }
                },
                selectedTags = build.tags,
                description = build.description,
                ivHp = build.ivHp,
                ivAttack = build.ivAttack,
                ivMagicAttack = build.ivMagicAttack,
                ivDefense = build.ivDefense,
                ivMagicDefense = build.ivMagicDefense,
                ivSpeed = build.ivSpeed,
                // 读回已发布配置的 shared_build_id（保存时透传/判断更新，对齐 Flutter widget.build?.sharedBuildId）。
                existingSharedBuildId = build.sharedBuildId,
                // 模式横幅初始化（编辑已发布配置显公开，对齐 Flutter _isSharedMode = widget.build?.isShared）。
                initialIsShared = build.isShared,
            )
            // 加载精灵
            val pet = _uiState.value.allPets.find { it.id == build.petFormId }
            if (pet != null) {
                selectPet(pet)
            }
            // 加载技能
            if (build.skillIds.isNotEmpty()) {
                val skills = petRepository.getAllSkills()
                val selected = build.skillIds.map { id -> skills.find { it.id == id } }
                _uiState.value = _uiState.value.copy(
                    selectedSkills = selected + List(4 - selected.size) { null },
                )
            }
            // B4-8：进程回收/误退恢复——草稿比 DB updatedAt 新才覆盖（L1-019 显式时间戳，禁止盲恢复旧草稿）。
            restoreDraftIfNewer(build.id, dbUpdatedAt = build.updatedAt)
            draftCaptureEnabled = true
        }
    }

    /** 选择精灵（DB 载入路径：不调整血脉——已存配置的血脉是用户显式选择，禁止被回退规则覆盖）。 */
    fun selectPet(pet: PetForm?) {
        selectPetInternal(pet)
    }

    /**
     * 选精灵弹层回调（B4-8 对齐 Web handlePickPet）：保留 IV/性格/球/标签，清空技能，
     * 血脉按新形态属性集回退（[fallbackBloodline]）。
     */
    fun onPetPicked(pet: PetForm?) {
        if (pet == null) return
        val cur = _uiState.value
        selectPetInternal(pet)
        // 空血脉也走回退：游戏不存在无血脉，默认 = 新形态首个系别（2026-11-20 用户口径）
        _uiState.value = _uiState.value.copy(
            selectedBloodline = fallbackBloodline(cur.selectedBloodline, pet),
        )
    }

    /**
     * 形态切换（B4-8 对齐 Web handleFormChange，排除首领形态由 [UiState.selectableForms] 保证）：
     * formId 变更 + 清空技能槽 + 血脉回退（首领血脉保留；系别血脉不在新形态属性集 →
     * 回退新形态主属性血脉；对齐 Flutter/Web fallbackBloodline）。
     * 空血脉同样回退首个系别（2026-11-20 起不再保留「无血脉」空态）。
     */
    fun changePetForm(form: PetForm) {
        if (form.id == _uiState.value.selectedPet?.id) return
        val cur = _uiState.value
        selectPetInternal(form)
        _uiState.value = _uiState.value.copy(
            selectedBloodline = fallbackBloodline(cur.selectedBloodline, form),
        )
    }

    /**
     * 使用已有配置回灌（B4-8 对齐 Web handleApplyBuild / BuildSelectionDialog）：
     * 整体载入 精灵+形态/性格/IV/血脉/球/技能；**保留** title(配置描述)/tags/isShared/sharedBuildId
     * 身份字段。登记差异：Web 同步载入培养三轴（等级/突破/成长），Android PetBuild 契约无该三字段
     * （DBT-DATA-050 / B11 同批收敛后再补）。
     */
    fun applyExistingBuild(source: PetBuild) {
        viewModelScope.launch {
            val form = _uiState.value.allPets.find { it.id == source.petFormId }
            if (form == null) {
                _uiState.value = _uiState.value.copy(
                    toastMessage = "该配置的精灵形态不在当前图鉴，无法回灌",
                )
                return@launch
            }
            selectPetInternal(form)
            val skillIds = source.skillIds.take(4)
            val skills = if (skillIds.isNotEmpty()) {
                runCatching { petRepository.getAllSkills() }.getOrDefault(emptyList())
            } else emptyList()
            val selected = skillIds.map { id -> skills.find { it.id == id } } + List(4 - skillIds.size) { null }
            _uiState.value = _uiState.value.copy(
                selectedNature = source.nature,
                selectedBloodline = source.bloodline,
                selectedBallType = source.ballType?.let { name ->
                    BallType.entries.firstOrNull { it.name == name }
                },
                selectedSkills = selected,
                ivHp = source.ivHp,
                ivAttack = source.ivAttack,
                ivMagicAttack = source.ivMagicAttack,
                ivDefense = source.ivDefense,
                ivMagicDefense = source.ivMagicDefense,
                ivSpeed = source.ivSpeed,
                toastMessage = "已载入「${source.petName}」配置（描述/标签保留当前编辑值）",
            )
        }
    }

    /** 选精灵内部实现：清技能 + 更新可切换形态 + 重载技能池（UI 与 DB 载入共用）。 */
    private fun selectPetInternal(pet: PetForm?) {
        val familyId = pet?.familyId
        val selectable = if (pet == null) emptyList() else {
            _uiState.value.allPets.filter {
                // 同家族可切换形态（familyId 为空的旧数据按 petName 兜底）；排除首领形态
                // （首领形态是战斗内临时进化，不能在配置阶段直接携带，对齐 Web/Flutter _selectableForms）。
                (if (it.familyId.isNotEmpty() && familyId?.isNotEmpty() == true) it.familyId == familyId
                else it.petName == pet.petName) && it.formType != "leader"
            }
        }
        _uiState.value = _uiState.value.copy(
            selectedPet = pet,
            selectableForms = selectable,
            selectedSkills = listOf(null, null, null, null),
        )
        if (pet != null) {
            viewModelScope.launch {
                try {
                    // 技能池带学习方式（base/stone/bloodline），供技能选择浮层
                    // 「全部/基础/技能石/血脉」分组筛选（对齐 Flutter SkillPool）。
                    val skills = petRepository.skillsForFormWithMethod(pet.id)
                    _uiState.value = _uiState.value.copy(petSkillPool = skills)
                } catch (_: Exception) {}
            }
        }
    }

    /**
     * 血脉回退规则（对齐 Flutter/Web fallbackBloodline）：
     * - 首领血脉：保留（首领血脉可由任意普通形态携带）
     * - 系别血脉：旧系别不在新形态属性集合 → 回退新形态主属性血脉
     * - 空（未设置）：回退新形态主属性血脉——游戏不存在无血脉，默认 = 首个系别
     *   （2026-11-20 用户口径；此前保持为空是旧「无血脉可选」语义，已废止）
     */
    private fun fallbackBloodline(cur: String, form: PetForm): String {
        if (cur == "首领血脉") return cur
        val curType = bloodlineTypeOfName(cur)
        val formTypes = buildSet {
            add(form.primaryType)
            form.secondaryType?.let { add(it) }
        }
        return if (curType != null && curType in formTypes) cur
        else bloodlineNameOfType(form.primaryType) ?: ""
    }

    /** 选择技能（按槽位直接写入；保留兼容，当前 UI 已改走 [togglePoolSkill] 连续选择流）。 */
    fun selectSkill(slotIndex: Int, skill: Skill?) {
        val current = _uiState.value.selectedSkills.toMutableList()
        if (slotIndex in 0..3) {
            current[slotIndex] = skill
        }
        _uiState.value = _uiState.value.copy(selectedSkills = current)
    }

    /**
     * 技能池点击（2026-08-27 对齐 Flutter pet_build_edit_page._onSkillPoolTapped）：
     * - 已选同名技能且不可重复 → 取消选中（空位保留，不自动排列）
     * - 未选非血脉技能 → 按从 1 到 4 的顺序填补空位；满 → 提示「技能槽已满」不写入
     * - 血脉技能最多 1 个：先清除其他血脉技能再填补空位（满槽时替换路径仍可走）
     * - 选对应属性血脉技能后自动切换血脉并提示「已自动切换为X血脉」
     * 面板不自动关闭、连续选择由 UI 层保证。
     */
    fun togglePoolSkill(skillId: Int) {
        val state = _uiState.value
        val skill = state.petSkillPool.firstOrNull { it.id == skillId } ?: return
        val current = state.selectedSkills.toMutableList()
        val canDuplicate = state.selectedPet?.canDuplicateSkills ?: false

        val existingSlot = current.indexOfFirst { it?.id == skillId }
        when {
            // 1. 不可重复 + 已选该技能 → 取消选中（空位保留）。
            !canDuplicate && existingSlot >= 0 -> current[existingSlot] = null

            // 2. 血脉技能：清除其他血脉技能（最多 1 个），填入第一个空位。
            skill.learnMethod == "bloodline" -> {
                val bloodlineIds = state.petSkillPool
                    .filter { it.learnMethod == "bloodline" && it.id != skill.id }
                    .map { it.id }
                    .toSet()
                for (i in current.indices) {
                    if (current[i]?.id in bloodlineIds) current[i] = null
                }
                val empty = current.indexOf(null)
                if (empty >= 0) current[empty] = skill else return // 清除后仍无空位（理论不可达）
            }

            // 3. 未选非血脉技能 → 填第一个空位；无空位提示（对齐 Flutter「技能槽已满」）。
            else -> {
                val empty = current.indexOf(null)
                if (empty < 0) {
                    _uiState.value = state.copy(toastMessage = "技能槽已满，请先移除一个技能")
                    return
                }
                current[empty] = skill
            }
        }

        var bloodline = state.selectedBloodline
        if (skill.learnMethod == "bloodline") {
            val target = bloodlineNameOfType(skill.type)
            if (target != null && bloodline != target) {
                bloodline = target
                _uiState.value = state.copy(
                    toastMessage = "已自动切换为${target.removeSuffix("系血脉")}血脉",
                )
            }
        }

        _uiState.value = state.copy(selectedSkills = current, selectedBloodline = bloodline)
    }

    /** UI 提示消费完成（清空 [UiState.toastMessage]，避免重复弹出）。 */
    fun consumeToast() {
        if (_uiState.value.toastMessage != null) {
            _uiState.value = _uiState.value.copy(toastMessage = null)
        }
    }

    /** 移除技能（按技能 ID 定位第一个匹配槽位清空，技能详情浮窗「移除」按钮用）。 */
    fun removeSkill(skillId: Int) {
        val current = _uiState.value.selectedSkills.toMutableList()
        val idx = current.indexOfFirst { it?.id == skillId }
        if (idx in 0..3) {
            current[idx] = null
        }
        _uiState.value = _uiState.value.copy(selectedSkills = current)
    }

    /**
     * 更新个体值（IvSelector 回调；value 为引擎内部存储值 ×6，未选为 0）。
     *
     * @param key 属性键：hp/attack/magicAttack/defense/magicDefense/speed（与 IvSelector ivs Map 键一致）。
     */
    fun onIvChange(key: String, value: Int) {
        _uiState.value = when (key) {
            "hp" -> _uiState.value.copy(ivHp = value)
            "attack" -> _uiState.value.copy(ivAttack = value)
            "magicAttack" -> _uiState.value.copy(ivMagicAttack = value)
            "defense" -> _uiState.value.copy(ivDefense = value)
            "magicDefense" -> _uiState.value.copy(ivMagicDefense = value)
            "speed" -> _uiState.value.copy(ivSpeed = value)
            else -> _uiState.value
        }
    }

    /** 选择性格。 */
    fun selectNature(nature: String) {
        _uiState.value = _uiState.value.copy(selectedNature = nature)
    }

    /**
     * 选择血脉（2026-08-27 对齐 Flutter TeamMemberEditor._onBloodlineChanged）：
     * - 空 / 旧「无血脉」调用 → 按当前形态首个系别兜底（游戏不存在无血脉，2026-11-20 用户口径）
     * - 切换后清除不再适配的血脉技能（基础/技能石技能保留），并提示「已经自动移除X」
     */
    fun selectBloodline(bloodline: String) {
        val state = _uiState.value
        val normalized = if (bloodline.isBlank() || bloodline == "无血脉") {
            bloodlineNameOfType(state.selectedPet?.primaryType ?: "") ?: bloodline
        } else bloodline
        if (normalized == state.selectedBloodline) return

        // 目标系别（英文枚举名）；首领血脉 → null（不匹配任何系别血脉技能）。
        val targetType = bloodlineTypeOfName(normalized)
        val current = state.selectedSkills.toMutableList()
        val removedNames = mutableListOf<String>()
        val poolById = state.petSkillPool.associateBy { it.id }
        for (i in current.indices) {
            val s = current[i]?.let { poolById[it.id] ?: it }
            val method = s?.learnMethod
            if (s == null || !(method == "bloodline" || (method != null && SkillLearnMethod.isBloodline(method)))) continue
            if (targetType == null || s.type != targetType) {
                removedNames.add(s.name)
                current[i] = null
            }
        }
        _uiState.value = state.copy(
            selectedBloodline = normalized,
            selectedSkills = current,
            toastMessage = if (removedNames.isNotEmpty()) {
                "已经自动移除${removedNames.joinToString("、")}"
            } else null,
        )
    }

    /** 属性英文名 → 「X系血脉」中文名（2026-11-08 收敛：表来自 Rust `lineupBloodTable`）。 */
    private fun bloodlineNameOfType(type: String): String? =
        BloodlineSemantics.nameOfElement(type)

    /** 「X系血脉」中文名 → 属性英文名（历史兼容别名由 Rust `parse_bloodline_id` 承担）。 */
    private fun bloodlineTypeOfName(name: String): String? =
        BloodlineSemantics.elementOfName(name)

    /**
     * 选择咕噜球类型（"契约的形状"特性持有者入口，对齐 Flutter BallSelector.onSelect）。
     */
    fun onBallTypeSelected(ball: BallType) {
        _uiState.value = _uiState.value.copy(selectedBallType = ball)
    }

    /** 切换标签。 */
    fun toggleTag(tag: String) {
        val current = _uiState.value.selectedTags.toMutableList()
        if (tag in current) {
            current.remove(tag)
        } else {
            current.add(tag)
        }
        _uiState.value = _uiState.value.copy(selectedTags = current)
    }

    /** 更新描述。 */
    fun onDescriptionChanged(desc: String) {
        _uiState.value = _uiState.value.copy(description = desc)
    }

    /**
     * 保存按钮入口（对齐 Flutter _onSave）：
     * - 未选精灵 → 提示「请选择精灵」
     * - 公开模式未登录 → 弹登录引导对话框并中止保存（不落本地，对齐 Flutter 401 前置检查）
     * - 私有模式 → 本地保存
     * - 公开模式 → 本地保存 + 发布/更新到广场（POST/PUT /social/pet-builds）→ 回写 sharedBuildId
     *
     * 完成后统一置 [UiState.saveCompleted]（成功或广场同步失败都会返回，对齐 Flutter
     * _onSave 结束后无条件 Navigator.pop；仅未登录/未选精灵中止）。
     */
    fun saveBuild(isSharedMode: Boolean) {
        val state = _uiState.value
        if (state.selectedPet == null) {
            _uiState.value = state.copy(toastMessage = "请选择精灵")
            return
        }
        // 公开模式发布到广场需要登录（对齐 Flutter 2026-08-07 约束）：
        // 未登录引导登录并中止保存，避免「本地已保存但广场同步失败」的歧义提示。
        if (isSharedMode && !authRepository.isLoggedIn()) {
            _uiState.value = state.copy(showLoginGuideDialog = true)
            return
        }
        viewModelScope.launch {
            _uiState.value = _uiState.value.copy(isSaving = true)
            val s = _uiState.value
            val pet = s.selectedPet!!

            // 保存前规整技能槽（非空技能紧凑到前面，空槽位推到末尾，对齐 Flutter _onSave）。
            val compactedSlots = MutableList<Skill?>(4) { null }
            s.selectedSkills.filterNotNull().take(4).forEachIndexed { i, skill ->
                compactedSlots[i] = skill
            }

            // 配置描述非必填，留空时自动以「精灵名·形态名」为标题（对齐 Flutter 2026-07-28 确认）。
            // 发布标题 = 配置名称；Android 无独立发布描述字段，发布描述恒空。
            val defaultName = if (pet.formName.isNotBlank()) "${pet.petName} · ${pet.formName}"
            else pet.petName
            val effectiveName = s.description.trim().ifEmpty { defaultName }

            val build = PetBuild(
                id = s.buildId,
                petFormId = pet.id,
                petName = pet.petName,
                formName = pet.formName,
                primaryType = pet.primaryType,
                secondaryType = pet.secondaryType,
                nature = s.selectedNature,
                bloodline = s.selectedBloodline,
                ballType = s.selectedBallType?.name,
                skillIds = compactedSlots.filterNotNull().map { it.id },
                skillNames = compactedSlots.filterNotNull().map { it.name },
                ivHp = s.ivHp.coerceAtLeast(0),
                ivAttack = s.ivAttack.coerceAtLeast(0),
                ivMagicAttack = s.ivMagicAttack.coerceAtLeast(0),
                ivDefense = s.ivDefense.coerceAtLeast(0),
                ivMagicDefense = s.ivMagicDefense.coerceAtLeast(0),
                ivSpeed = s.ivSpeed.coerceAtLeast(0),
                tags = s.selectedTags,
                description = s.description,
                isShared = isSharedMode,
                // 已发布配置切回私有：保留 sharedBuildId（方便后续重新发布，对齐 Flutter）。
                sharedBuildId = s.existingSharedBuildId,
                publishTitle = effectiveName,
                publishDescription = "",
            )

            // 1. 保存到本地（含分享字段，is_dirty 由 FFI 强制标脏待云同步）
            try {
                buildRepository.save(build)
            } catch (e: Exception) {
                _uiState.value = _uiState.value.copy(
                    isSaving = false,
                    saveCompleted = true,
                    toastMessage = "保存失败：${e.message}",
                )
                return@launch
            }
            // B4-8：本地已落库 → 草稿使命完成（失败路径保留草稿，编辑内容不丢）；刷新回灌数据源。
            clearDraftsOnSave(s.buildId)
            _uiState.value = _uiState.value.copy(
                savedBuilds = runCatching { buildRepository.getAll() }.getOrDefault(_uiState.value.savedBuilds),
            )

            // 1.5 ADR-186 v1.1：本地保存后自动跨端同步（fire-and-forget；失败不影响保存结果）
            viewModelScope.launch {
                runCatching { petBuildSyncRepository.syncNow() }
                    .onFailure { Log.w("PetBuildEditViewModel", "保存后自动同步失败（下次重试）: ${it.message}") }
            }

            // 2. 公开模式：发布/更新到广场（对齐 Flutter 先本地保存再 publish/update）
            if (isSharedMode) {
                publishToPlaza(build, effectiveName, s)
            } else {
                _uiState.value = _uiState.value.copy(
                    isSaving = false,
                    saveCompleted = true,
                    toastMessage = "保存成功",
                )
            }
        }
    }

    /**
     * 公开模式发布/更新到精灵配置广场（在本地保存成功之后调用）。
     *
     * - 已发布（[UiState.existingSharedBuildId] 非空）→ PUT 更新
     * - 未发布 → POST 新投稿 → 成功后回写 sharedBuildId 到本地（对齐 Flutter _onSave 回写）
     *
     * 成功置「发布成功/更新成功」，失败置「本地已保存，但广场同步失败：详情」；
     * 两种结果都会置 [UiState.saveCompleted]（UI pop 返回，对齐 Flutter）。
     */
    private suspend fun publishToPlaza(build: PetBuild, title: String, s: UiState) {
        val token = authRepository.getAccessTokenValue()
        if (token.isNullOrBlank()) {
            _uiState.value = _uiState.value.copy(
                isSaving = false,
                saveCompleted = true,
                toastMessage = "本地已保存，但广场同步失败：未登录",
            )
            return
        }
        val isUpdate = !s.existingSharedBuildId.isNullOrBlank()
        val snapshotJson = buildPetBuildSnapshotJson(build)
        try {
            if (isUpdate) {
                socialRepository.updatePetBuild(
                    buildId = s.existingSharedBuildId!!,
                    title = title,
                    description = null,
                    buildSnapshotJson = snapshotJson,
                    tags = s.selectedTags,
                    token = token,
                )
            } else {
                val sharedBuildId = socialRepository.publishPetBuild(
                    title = title,
                    description = null,
                    buildSnapshotJson = snapshotJson,
                    tags = s.selectedTags,
                    sourceBuildLocalId = build.id,
                    token = token,
                )
                // 发布成功后回写 sharedBuildId 到本地 DB（对齐 Flutter 发布成功回写逻辑）。
                if (!sharedBuildId.isNullOrBlank()) {
                    buildRepository.save(build.copy(isShared = true, sharedBuildId = sharedBuildId))
                }
            }
            _uiState.value = _uiState.value.copy(
                isSaving = false,
                saveCompleted = true,
                toastMessage = if (isUpdate) "更新成功" else "发布成功",
            )
        } catch (e: Exception) {
            Log.e("PetBuildEditViewModel", "发布异常（本地已保存，广场同步失败）: ${e.message}")
            _uiState.value = _uiState.value.copy(
                isSaving = false,
                saveCompleted = true,
                toastMessage = "本地已保存，但广场同步失败：${e.message}",
            )
        }
    }

    /**
     * 构造发布用 build_snapshot JSON 字符串（对齐 Rust 服务端 CreatePetBuildRequest
     * `build_snapshot_json` 契约 + Web petBuildStore.buildSnapshotJson 快照结构）。
     *
     * 服务端仅读取 pet_name / types 写库（广场列表展示）；其余字段供详情页展示。
     * 个体值按 Flutter withMaxIvs 语义：选中项（>0）→ 60（内部 ×6 满档），未选 → 0。
     */
    private fun buildPetBuildSnapshotJson(build: PetBuild): String {
        val types = buildList {
            add(build.primaryType)
            build.secondaryType?.takeIf { it.isNotBlank() && it != build.primaryType }?.let { add(it) }
        }
        val ivs = JsonObject().apply {
            addProperty("hp", if (build.ivHp > 0) 60 else 0)
            addProperty("attack", if (build.ivAttack > 0) 60 else 0)
            addProperty("magicAttack", if (build.ivMagicAttack > 0) 60 else 0)
            addProperty("defense", if (build.ivDefense > 0) 60 else 0)
            addProperty("magicDefense", if (build.ivMagicDefense > 0) 60 else 0)
            addProperty("speed", if (build.ivSpeed > 0) 60 else 0)
        }
        val snapshot = JsonObject().apply {
            addProperty("pet_name", build.petName)
            if (build.formName.isNotBlank()) addProperty("form_name", build.formName)
            add("types", com.google.gson.JsonArray().also { arr -> types.forEach { arr.add(it) } })
            addProperty("nature", build.nature)
            add("ivs", ivs)
            if (build.bloodline.isNotBlank()) addProperty("bloodline", build.bloodline)
            build.ballType?.takeIf { it.isNotBlank() }?.let { addProperty("ball_type", it) }
            add("skills", com.google.gson.JsonArray().also { arr -> build.skillIds.forEach { arr.add(it) } })
        }
        return snapshot.toString()
    }

    /** 关闭登录引导对话框（「取消」按钮；「去登录」由 UI 关闭并跳转 login 路由）。 */
    fun dismissLoginGuideDialog() {
        _uiState.value = _uiState.value.copy(showLoginGuideDialog = false)
    }

    /** 保存/发布完成事件消费（UI pop 后清空，防配置变更重复触发）。 */
    fun consumeSaveCompleted() {
        if (_uiState.value.saveCompleted) {
            _uiState.value = _uiState.value.copy(saveCompleted = false)
        }
    }

    // ── B4-8 草稿层实现（SharedPreferences JSON 单键；对齐 Web localStorage 语义） ──

    /** 草稿快照（编辑态可变字段的最小集；petFormId + skillIds 反查 Skill 重建）。 */
    private data class BuildDraft(
        val selectedPetId: String = "",
        val selectedNature: String = "无修正",
        val selectedBloodline: String = "",
        val selectedBallType: String? = null,
        val selectedTags: List<String> = emptyList(),
        val description: String = "",
        val ivHp: Int = 0,
        val ivAttack: Int = 0,
        val ivMagicAttack: Int = 0,
        val ivDefense: Int = 0,
        val ivMagicDefense: Int = 0,
        val ivSpeed: Int = 0,
        val skillIds: List<Int> = emptyList(),
        val savedAt: Long = 0L,
    )

    /** 草稿是否有实质内容（对齐 Web buildDraftHasContent：防空壳草稿静默恢复成「假编辑态」）。 */
    private fun BuildDraft.hasContent(): Boolean =
        selectedPetId.isNotEmpty() || description.isNotBlank() || selectedBloodline.isNotEmpty() ||
            selectedTags.isNotEmpty() || skillIds.isNotEmpty() ||
            listOf(ivHp, ivAttack, ivMagicAttack, ivDefense, ivMagicDefense, ivSpeed).any { it > 0 }

    private fun persistDraft(state: UiState) {
        val draft = BuildDraft(
            selectedPetId = state.selectedPet?.id ?: "",
            selectedNature = state.selectedNature,
            selectedBloodline = state.selectedBloodline,
            selectedBallType = state.selectedBallType?.name,
            selectedTags = state.selectedTags,
            description = state.description,
            ivHp = state.ivHp, ivAttack = state.ivAttack, ivMagicAttack = state.ivMagicAttack,
            ivDefense = state.ivDefense, ivMagicDefense = state.ivMagicDefense, ivSpeed = state.ivSpeed,
            skillIds = state.selectedSkills.filterNotNull().map { it.id },
            savedAt = System.currentTimeMillis(),
        )
        val key = if (state.isNew) DRAFT_KEY_NEW else state.buildId
        if (!draft.hasContent()) {
            draftPrefs.edit().remove(key).apply()
            return
        }
        draftPrefs.edit().putString(key, Gson().toJson(draft)).apply()
    }

    /**
     * 草稿恢复（仅当草稿比 DB updatedAt 新时生效，L1-019：恢复动作显式 Toast 告知）。
     * 恢复 = 以草稿字段覆盖当前编辑态（精灵/技能经 ID 反查重建）。
     */
    private fun restoreDraftIfNewer(key: String, dbUpdatedAt: Long) {
        val raw = draftPrefs.getString(key, null) ?: return
        val draft = runCatching { Gson().fromJson(raw, BuildDraft::class.java) }.getOrNull() ?: return
        if (!draft.hasContent() || draft.savedAt <= dbUpdatedAt) return
        viewModelScope.launch {
            val pet = _uiState.value.allPets.find { it.id == draft.selectedPetId }
            if (pet != null) {
                selectPetInternal(pet)
            }
            val skills = if (draft.skillIds.isNotEmpty()) {
                runCatching { petRepository.getAllSkills() }.getOrDefault(emptyList())
            } else emptyList()
            val selected = draft.skillIds.take(4)
                .map { id -> skills.find { it.id == id } } + List(4 - draft.skillIds.take(4).size) { null }
            _uiState.value = _uiState.value.copy(
                selectedNature = draft.selectedNature,
                selectedBloodline = draft.selectedBloodline,
                selectedBallType = draft.selectedBallType?.let { name ->
                    BallType.entries.firstOrNull { it.name == name }
                },
                selectedTags = draft.selectedTags,
                description = draft.description,
                ivHp = draft.ivHp, ivAttack = draft.ivAttack, ivMagicAttack = draft.ivMagicAttack,
                ivDefense = draft.ivDefense, ivMagicDefense = draft.ivMagicDefense, ivSpeed = draft.ivSpeed,
                selectedSkills = if (pet != null) selected else listOf(null, null, null, null),
                toastMessage = "已恢复未保存的草稿",
            )
        }
    }

    /** 保存成功后清除草稿（新建模式草稿键固定 DRAFT_KEY_NEW，一并清除）。 */
    private fun clearDraftsOnSave(buildId: String) {
        draftPrefs.edit().remove(buildId).remove(DRAFT_KEY_NEW).apply()
    }

    companion object {
        private const val DRAFT_PREFS = "pet_build_draft"
        private const val DRAFT_KEY_NEW = "new"
    }
}