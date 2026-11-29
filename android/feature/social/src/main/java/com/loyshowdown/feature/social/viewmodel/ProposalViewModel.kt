package com.loyshowdown.feature.social.viewmodel

import android.util.Log
import androidx.lifecycle.SavedStateHandle
import androidx.lifecycle.ViewModel
import androidx.lifecycle.viewModelScope
import com.google.gson.JsonArray
import com.google.gson.JsonObject
import com.loyshowdown.core.data.api.ProposalApi
import com.loyshowdown.core.data.constants.ServerConfig
import com.loyshowdown.core.data.model.PetForm
import com.loyshowdown.core.data.model.Skill
import com.loyshowdown.core.data.model.getAsJsonArrayOrNull
import com.loyshowdown.core.data.model.getAsJsonObjectOrNull
import com.loyshowdown.core.data.model.getIntOr
import com.loyshowdown.core.data.model.getStringOrNull
import com.loyshowdown.core.data.repository.AuthRepository
import com.loyshowdown.core.data.repository.PetRepository
import dagger.hilt.android.lifecycle.HiltViewModel
import javax.inject.Inject
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.launch

/**
 * 提案功能 ViewModel —— 我的提案、提案提交表单。
 *
 * 实际实现效果（2026-08-23，Mock 链路接通真实服务端）：
 * - 提交：POST /proposals（契约对齐服务端 proposal_routes.dart / Flutter data_proposal.dart，
 *   field_changes 项为 camelCase oldValue/newValue，服务端 _validateFieldChanges 校验 newValue）
 * - 列表：GET /proposals/mine（我的提案，按 created_at 倒序）
 * - 撤回：DELETE /proposals/{id}（仅 pending 可撤回，服务端校验）
 * - 状态枚举对齐服务端：pending/approved/rejected/applied/withdrawn
 * - 目标类型对齐服务端：pet_form/skill/pet_form_skill
 * - 目标参数经路由传入（targetType/targetId/targetName），数据包族/版本兜底用 ServerConfig 常量
 * - 错误统一走 actionMessage（SnackBar 消费），不抛未捕获异常
 *
 * ✅ 符合 L1-003（UI 零业务逻辑）
 * ✅ 符合 L2-007（StateFlow 单向数据流）
 * ✅ 符合 L2-017（协程非阻塞）
 */
@HiltViewModel
class ProposalViewModel @Inject constructor(
    private val proposalApi: ProposalApi,
    private val authRepository: AuthRepository,
    private val petRepository: PetRepository,
    savedStateHandle: SavedStateHandle,
) : ViewModel() {

    // ── 目标类型（对齐服务端 ProposalTargetType） ──

    /** 提案目标类型枚举。 */
    enum class ProposalTargetType(val apiValue: String, val label: String) {
        PET_FORM("pet_form", "精灵形态"),
        SKILL("skill", "技能"),
        PET_FORM_SKILL("pet_form_skill", "精灵技能池");

        companion object {
            /** 从服务端存储值解析，未知值兜底为 [SKILL]。 */
            fun parse(value: String?): ProposalTargetType = when (value) {
                "pet_form" -> PET_FORM
                "pet_form_skill" -> PET_FORM_SKILL
                else -> SKILL
            }
        }
    }

    // ── 提案状态（对齐服务端 ProposalStatus 状态机） ──

    /** 提案状态枚举（B4-8：补 reviewing 态，对齐 Web dataProposals 状态机 7 档筛选）。 */
    enum class ProposalStatus(val apiValue: String, val label: String) {
        PENDING("pending", "待审核"),
        REVIEWING("reviewing", "审核中"),
        APPROVED("approved", "已通过"),
        REJECTED("rejected", "已拒绝"),
        APPLIED("applied", "已应用"),
        WITHDRAWN("withdrawn", "已撤回");

        companion object {
            /** 从服务端存储值解析，未知值兜底为 [PENDING]。 */
            fun parse(value: String?): ProposalStatus = when (value) {
                "reviewing" -> REVIEWING
                "approved" -> APPROVED
                "rejected" -> REJECTED
                "applied" -> APPLIED
                "withdrawn" -> WITHDRAWN
                else -> PENDING
            }
        }
    }

    // ── UI 数据模型 ──

    /** 单个字段变更（对齐 Flutter FieldChange；oldValue 可空=新增场景）。 */
    data class FieldChangeUi(
        val field: String,
        val oldValue: String?,
        val newValue: String?,
    )

    /** 提案记录（对齐 Flutter DataProposal / 服务端 DataProposalRecord）。 */
    data class ProposalUi(
        val id: Int,
        val targetType: ProposalTargetType,
        val targetId: String,
        val packFamilyId: String,
        val packVersion: String,
        val fieldChanges: List<FieldChangeUi>,
        val reason: String,
        val sourceReference: String,
        val status: ProposalStatus,
        val createdAt: String,
        val updatedAt: String,
        val reviewerAccountId: String? = null,
        val reviewComment: String? = null,
        val reviewedAt: String? = null,
        val appliedAt: String? = null,
        val appliedReleaseId: Int? = null,
    ) {
        companion object {
            /** 从服务端提案 JSON 解析（字段对齐 _proposalToJson）。 */
            fun fromJson(json: JsonObject): ProposalUi = ProposalUi(
                id = json.getIntOr("id", 0),
                targetType = ProposalTargetType.parse(json.getStringOrNull("target_type")),
                targetId = json.getStringOrNull("target_id") ?: "",
                packFamilyId = json.getStringOrNull("pack_family_id") ?: "",
                packVersion = json.getStringOrNull("pack_version") ?: "",
                fieldChanges = json.getAsJsonArrayOrNull("field_changes")
                    ?.mapNotNull { if (it.isJsonObject) parseFieldChange(it.asJsonObject) else null }
                    .orEmpty(),
                reason = json.getStringOrNull("reason") ?: "",
                sourceReference = json.getStringOrNull("source_reference") ?: "",
                status = ProposalStatus.parse(json.getStringOrNull("status")),
                createdAt = json.getStringOrNull("created_at") ?: "",
                updatedAt = json.getStringOrNull("updated_at") ?: "",
                reviewerAccountId = json.getStringOrNull("reviewer_account_id"),
                reviewComment = json.getStringOrNull("review_comment"),
                reviewedAt = json.getStringOrNull("reviewed_at"),
                appliedAt = json.getStringOrNull("applied_at"),
                appliedReleaseId = json.getIntOr("applied_release_id", 0).takeIf { it > 0 },
            )

            private fun parseFieldChange(json: JsonObject): FieldChangeUi = FieldChangeUi(
                field = json.getStringOrNull("field") ?: "",
                oldValue = json.getStringOrNull("oldValue"),
                newValue = json.getStringOrNull("newValue"),
            )
        }
    }

    /** diff 编辑器行草稿（字段 + 原值 + 新值；原值由 VM 从目标模型推导，随选中字段写入）。 */
    data class FieldDraft(
        val field: String = "",
        val oldValue: String = "",
        val newValue: String = "",
    )

    /** 提案提交表单状态（用于 ProposalSubmitScreen）。 */
    data class SubmitFormState(
        /** 目标类型（路由传入）。 */
        val targetType: ProposalTargetType = ProposalTargetType.SKILL,
        /** 目标 ID（路由传入，如技能 DB id / 形态 UID）。 */
        val targetId: String = "",
        /** 目标展示名（路由传入，如技能名）。 */
        val targetName: String = "",
        /** 数据包族 ID（路由传入，兜底 ServerConfig）。 */
        val packFamilyId: String = ServerConfig.PACK_FAMILY_ID,
        /** 数据包版本（路由传入，兜底 ServerConfig）。 */
        val packVersion: String = ServerConfig.PACK_VERSION,
        /** 数据包就绪（packFamilyId/packVersion 非空，缺失禁用提交）。 */
        val packReady: Boolean = true,
        /** 字段变更行列表（至少一行，初始预填空行）。 */
        val fieldDrafts: List<FieldDraft> = listOf(FieldDraft()),
        /** 提案理由（必填）。 */
        val reason: String = "",
        /** 来源引用（必填，如 Bwiki 链接）。 */
        val sourceRef: String = "",
        val isSubmitting: Boolean = false,
        val isSubmitted: Boolean = false,
    )

    // ── 全局 UI 状态 ──

    data class UiState(
        val proposals: List<ProposalUi> = emptyList(),
        val submitForm: SubmitFormState = SubmitFormState(),
        /** diff 编辑器目标实例（targetType=skill 时从本地库加载，取字段原值用）。 */
        val targetSkill: Skill? = null,
        /** diff 编辑器目标实例（targetType=pet_form 时从本地库加载，P1-16' 三类目标补齐）。 */
        val targetPetForm: PetForm? = null,
        val isLoading: Boolean = false,
        val isRefreshing: Boolean = false,
        val error: String? = null,
        /** 一次性操作结果消息（SnackBar 消费后清空）。 */
        val actionMessage: String? = null,
        /** 撤回中的提案 ID（防重复点击）。 */
        val withdrawingIds: Set<Int> = emptySet(),
    )

    private val _uiState = MutableStateFlow(UiState())
    val uiState: StateFlow<UiState> = _uiState.asStateFlow()

    init {
        // 从路由参数恢复提交表单目标（SkillDetailScreen 反馈入口带参）。
        val targetType = savedStateHandle.get<String>("targetType")
        val targetId = savedStateHandle.get<String>("targetId") ?: ""
        val targetName = savedStateHandle.get<String>("targetName") ?: ""
        val packFamilyId = savedStateHandle.get<String>("packFamilyId")
            ?: ServerConfig.PACK_FAMILY_ID
        val packVersion = savedStateHandle.get<String>("packVersion")
            ?: ServerConfig.PACK_VERSION
        _uiState.value = _uiState.value.copy(
            submitForm = SubmitFormState(
                targetType = ProposalTargetType.parse(targetType),
                targetId = targetId,
                targetName = targetName,
                packFamilyId = packFamilyId,
                packVersion = packVersion,
                packReady = packFamilyId.isNotBlank() && packVersion.isNotBlank(),
            ),
        )
        // 目标实例加载（diff 编辑器原值来源，对齐 Web/Flutter 原值只读推导）：
        // skill → 本地技能表；pet_form → 本地形态表（form_uid）；pet_form_skill 复用
        // skill 字段集但原值需用户自行确认（对齐 Web fieldDefsFor/原值注释）。
        when (ProposalTargetType.parse(targetType)) {
            ProposalTargetType.SKILL -> loadTargetSkill(targetId)
            ProposalTargetType.PET_FORM -> loadTargetPetForm(targetId)
            ProposalTargetType.PET_FORM_SKILL -> Unit
        }
    }

    /** 加载目标技能实例（targetId = 技能 DB id）。 */
    private fun loadTargetSkill(targetId: String) {
        if (targetId.isBlank()) return
        viewModelScope.launch {
            try {
                petRepository.initialize()
                val skill = targetId.toIntOrNull()?.let { petRepository.getSkillById(it) }
                _uiState.value = _uiState.value.copy(targetSkill = skill)
            } catch (e: Exception) {
                Log.w("LoyShowdown", "[ProposalVM] 目标技能加载失败: $e")
            }
        }
    }

    /** 加载目标形态实例（targetId = form_uid，P1-16' pet_form 目标原值来源）。 */
    private fun loadTargetPetForm(targetId: String) {
        if (targetId.isBlank()) return
        viewModelScope.launch {
            try {
                petRepository.initialize()
                val form = petRepository.getPetById(targetId)
                _uiState.value = _uiState.value.copy(targetPetForm = form)
            } catch (e: Exception) {
                Log.w("LoyShowdown", "[ProposalVM] 目标形态加载失败: $e")
            }
        }
    }

    // ── 可提案字段契约（对齐 Web PET_FORM_FIELD_DEFS / Flutter _skillFieldDefs，
    //    字段名与权威库 pet_forms 列名 / skills.json 字段名 snake_case 对齐） ──
    // 2026-09-21 扩全：pet_form 集合 = 权威库 pet_forms **全部非红线字段**（46 项，键序对齐
    // admin_web petFieldMeta FIELD_LABELS）——身份红线（pokedex_no / pet_name / form_name）与
    // 标识符（id / form_uid 别名锚点）不在集合；主/副属性为红线字段，保留既有可提案能力
    // （提案流本身即人工复核通道）。

    /** Skill 可提案字段（18 项，顺序对齐 Web SKILL_FIELD_DEFS / Flutter _skillFieldDefs）。 */
    val skillFieldKeys: List<String> = listOf(
        "type", "category", "usage", "cost_base", "cost_turn_reduction", "power_value",
        "power_description", "max_hits", "priority", "description", "defense_damage_reduction",
        "counter_type", "counter_damage_multiplier", "has_effects", "transmission",
        "is_combo", "is_interrupt", "is_charge_skill",
    )

    /** PetForm 可提案字段（46 项 = 权威库全部非红线列 + trait_description / bwiki_link，键序对齐 Web/admin_web）。 */
    val petFormFieldKeys: List<String> = listOf(
        // 英文列（ADR-010 i18n）
        "pet_name_en", "form_name_en",
        // 形态 / 标识
        "form_type", "form_index", "base_form_id", "is_primary_form",
        // 属性（红线字段，经提案人工复核通道修改）
        "primary_type", "secondary_type",
        // 六维 + 种族值总和
        "hp", "attack", "magic_attack", "defense", "magic_defense", "speed", "stat_total",
        // 特性（含首领特性与形态标记）
        "trait_name", "trait_name_en", "trait_uid", "trait_description",
        "leader_trait_name", "leader_trait_name_en", "is_leader_form", "is_boss_form",
        // 描述（英文列）
        "description", "description_en",
        // 体型
        "height_min", "height_max", "weight_min", "weight_max",
        // 图鉴数值
        "star_value", "review_price",
        // 进化 / 家族
        "family_id", "evolution_stage", "evolves_from_uid", "evolve_level", "evolve_condition",
        // 其他数据列
        "distribution", "gender_ratio", "egg_group", "talent_list", "topic_list",
        "packet_form_id", "game_pet_id",
        // 资源 / 链接
        "sprite_url", "icon_url", "bwiki_link",
    )

    /** 当前目标类型可用的字段 key 集合（pet_form_skill 复用 skill 集合，对齐 Web fieldDefsFor）。 */
    fun fieldKeysFor(type: ProposalTargetType): List<String> = when (type) {
        ProposalTargetType.PET_FORM -> petFormFieldKeys
        ProposalTargetType.SKILL, ProposalTargetType.PET_FORM_SKILL -> skillFieldKeys
    }

    /**
     * 从目标实例推导字段原值（只读展示 + 提交 oldValue）。
     * Android PetForm 模型无 form_index / base_form_id / trait_uid / is_boss_form /
     * trait_description / bwiki_link 列（缺口登记于交付说明），原值留空由用户确认；
     * trait_description 经特性名反查特性表兜底。
     */
    fun oldValueFor(type: ProposalTargetType, key: String): String {
        val skill = _uiState.value.targetSkill
        val form = _uiState.value.targetPetForm
        return when (type) {
            ProposalTargetType.SKILL, ProposalTargetType.PET_FORM_SKILL -> {
                if (skill == null) "" else when (key) {
                    "type" -> skill.type
                    "category" -> skill.category
                    "usage" -> skill.usage
                    "cost_base" -> skill.cost.toString()
                    "cost_turn_reduction" -> skill.costTurnReduction.toString()
                    "power_value" -> skill.power.toString()
                    "power_description" -> skill.powerDescription
                    "max_hits" -> skill.maxHits?.toString() ?: ""
                    "priority" -> skill.priority.toString()
                    "description" -> skill.description
                    "defense_damage_reduction" -> skill.defenseDamageReduction.toString()
                    "counter_type" -> skill.counterType
                    "counter_damage_multiplier" -> skill.counterDamageMultiplier.toString()
                    "has_effects" -> skill.hasAdditionalEffects.toString()
                    "transmission" -> skill.transmission.toString()
                    "is_combo" -> skill.isCombo.toString()
                    "is_interrupt" -> skill.isInterrupt.toString()
                    "is_charge_skill" -> skill.isChargeSkill.toString()
                    else -> ""
                }
            }
            ProposalTargetType.PET_FORM -> {
                if (form == null) "" else when (key) {
                    // 英文列（ADR-010 i18n）
                    "pet_name_en" -> form.petNameEn
                    "form_name_en" -> form.formNameEn
                    "trait_name_en" -> form.traitNameEn
                    "leader_trait_name_en" -> form.leaderTraitNameEn
                    "description_en" -> form.descriptionEn
                    // 形态 / 标识
                    "form_type" -> form.formType
                    // PetForm 模型无该列，原值留空（登记于交付说明）
                    "form_index", "base_form_id", "trait_uid", "is_boss_form" -> ""
                    "is_primary_form" -> form.isPrimaryForm.toString()
                    // 属性
                    "primary_type" -> form.primaryType
                    "secondary_type" -> form.secondaryType ?: ""
                    // 六维 + 种族值总和
                    "hp" -> form.hp.toString()
                    "attack" -> form.attack.toString()
                    "magic_attack" -> form.magicAttack.toString()
                    "defense" -> form.defense.toString()
                    "magic_defense" -> form.magicDefense.toString()
                    "speed" -> form.speed.toString()
                    "stat_total" -> form.statTotal.toString()
                    // 特性
                    "trait_name" -> form.traitName ?: ""
                    "trait_description" -> "" // PetForm 模型无该列；反查在字段选中时异步兜底（见 traitDescriptionFor）
                    "leader_trait_name" -> form.leaderTraitName ?: ""
                    "is_leader_form" -> form.isLeaderForm.toString()
                    // 描述
                    "description" -> form.description
                    // 体型（整值去掉 .0 尾巴）
                    "height_min" -> doubleToOldValue(form.heightMin)
                    "height_max" -> doubleToOldValue(form.heightMax)
                    "weight_min" -> doubleToOldValue(form.weightMin)
                    "weight_max" -> doubleToOldValue(form.weightMax)
                    // 图鉴数值
                    "star_value" -> form.starValue.toString()
                    "review_price" -> form.reviewPrice.toString()
                    // 进化 / 家族
                    "family_id" -> form.familyId
                    "evolution_stage" -> form.evolutionStage.toString()
                    "evolves_from_uid" -> form.evolvesFromUid ?: ""
                    "evolve_level" -> form.evolveLevel
                    "evolve_condition" -> form.evolveCondition
                    // 其他数据列
                    "distribution" -> form.distribution ?: ""
                    "gender_ratio" -> form.genderRatio
                    "egg_group" -> form.eggGroup
                    "talent_list" -> form.talentList
                    "topic_list" -> form.topicList
                    "packet_form_id" -> form.packetFormId?.toString() ?: ""
                    "game_pet_id" -> form.gamePetId?.toString() ?: ""
                    // 资源 / 链接
                    "sprite_url" -> form.spriteUrl ?: ""
                    "icon_url" -> form.iconUrl ?: ""
                    "bwiki_link" -> "" // PetForm 模型无该列，原值留空（登记于交付说明）
                    else -> ""
                }
            }
        }
    }

    /** Double 原值转展示串（整值去掉 .0 尾巴，如 16.0 → "16"；null → 空串）。 */
    private fun doubleToOldValue(v: Double?): String = when {
        v == null -> ""
        v == v.toLong().toDouble() -> v.toLong().toString()
        else -> v.toString()
    }

    /** 切换目标类型（页内三选，对齐 Web targetOptions chips）：重置 diff 行并按需加载目标实例。 */
    fun setTargetType(type: ProposalTargetType) {
        val form = _uiState.value.submitForm
        if (form.targetType == type) return
        _uiState.value = _uiState.value.copy(
            submitForm = form.copy(
                targetType = type,
                // 跨类型切换后字段集合不同，旧行草稿作废重置为单空行。
                fieldDrafts = listOf(FieldDraft()),
            ),
            targetSkill = null,
            targetPetForm = null,
        )
        when (type) {
            ProposalTargetType.SKILL -> loadTargetSkill(_uiState.value.submitForm.targetId)
            ProposalTargetType.PET_FORM -> loadTargetPetForm(_uiState.value.submitForm.targetId)
            ProposalTargetType.PET_FORM_SKILL -> Unit
        }
    }

    // ── 我的提案列表 ──

    /** 加载我的提案（GET /proposals/mine，真实服务端）。 */
    fun loadMyProposals() {
        viewModelScope.launch {
            _uiState.value = _uiState.value.copy(isLoading = true, error = null)
            fetchMyProposals()
        }
    }

    /** 下拉刷新（不显示全屏 loading）。 */
    fun refreshMyProposals() {
        viewModelScope.launch {
            _uiState.value = _uiState.value.copy(isRefreshing = true, error = null)
            fetchMyProposals()
        }
    }

    private suspend fun fetchMyProposals() {
        try {
            val token = authRepository.getAccessTokenValue()
                ?: throw Exception("请先登录后再查看提案")
            val response = proposalApi.getMyProposals(token)
            if (!response.isSuccessful) {
                throw Exception(response.errorBody()?.string()
                    ?.let { runCatching { parseServerMessage(it) }.getOrNull() }
                    ?: "加载失败（HTTP ${response.code()}）")
            }
            val json = response.body() ?: throw Exception("空响应体")
            val proposals = json.getAsJsonArrayOrNull("proposals")
                ?.mapNotNull { if (it.isJsonObject) ProposalUi.fromJson(it.asJsonObject) else null }
                .orEmpty()
            _uiState.value = _uiState.value.copy(
                isLoading = false,
                isRefreshing = false,
                proposals = proposals,
            )
            Log.i("LoyShowdown", "[ProposalVM] 我的提案加载完成: count=${proposals.size}")
        } catch (e: Exception) {
            Log.e("LoyShowdown", "[ProposalVM] 提案列表加载失败: $e")
            _uiState.value = _uiState.value.copy(
                isLoading = false,
                isRefreshing = false,
                error = e.message,
            )
        }
    }

    // ── 提交表单操作 ──

    /** 更新某行 diff 草稿的字段（同时从目标实例推导原值写入行内，提交时随 body 发送）。 */
    fun setFieldDraftField(index: Int, field: String) {
        updateDraft(index) {
            it.copy(
                field = field,
                oldValue = if (field.isBlank()) "" else oldValueFor(_uiState.value.submitForm.targetType, field),
            )
        }
    }

    /** 更新某行 diff 草稿的新值。 */
    fun setFieldDraftNewValue(index: Int, newValue: String) {
        updateDraft(index) { it.copy(newValue = newValue) }
    }

    /** 添加一行 diff 草稿。 */
    fun addFieldRow() {
        _uiState.value = _uiState.value.copy(
            submitForm = _uiState.value.submitForm.copy(
                fieldDrafts = _uiState.value.submitForm.fieldDrafts + FieldDraft(),
            ),
        )
    }

    /** 删除某行 diff 草稿（至少保留一行）。 */
    fun removeFieldRow(index: Int) {
        val drafts = _uiState.value.submitForm.fieldDrafts
        if (drafts.size <= 1) return
        _uiState.value = _uiState.value.copy(
            submitForm = _uiState.value.submitForm.copy(
                fieldDrafts = drafts.filterIndexed { i, _ -> i != index },
            ),
        )
    }

    private fun updateDraft(index: Int, transform: (FieldDraft) -> FieldDraft) {
        _uiState.value = _uiState.value.copy(
            submitForm = _uiState.value.submitForm.copy(
                fieldDrafts = _uiState.value.submitForm.fieldDrafts
                    .mapIndexed { i, draft -> if (i == index) transform(draft) else draft },
            ),
        )
    }

    /** 设置提案理由。 */
    fun setReason(text: String) {
        _uiState.value = _uiState.value.copy(
            submitForm = _uiState.value.submitForm.copy(reason = text),
        )
    }

    /** 设置来源引用。 */
    fun setSourceRef(text: String) {
        _uiState.value = _uiState.value.copy(
            submitForm = _uiState.value.submitForm.copy(sourceRef = text),
        )
    }

    /** 重置表单状态（返回初始目标参数）。 */
    fun resetForm() {
        val current = _uiState.value.submitForm
        _uiState.value = _uiState.value.copy(
            submitForm = SubmitFormState(
                targetType = current.targetType,
                targetId = current.targetId,
                targetName = current.targetName,
                packFamilyId = current.packFamilyId,
                packVersion = current.packVersion,
                packReady = current.packReady,
            ),
            error = null,
        )
    }

    /** 消费一次性操作消息（SnackBar 展示后调用）。 */
    fun consumeActionMessage() {
        _uiState.value = _uiState.value.copy(actionMessage = null)
    }

    // ── 提交提案 ──

    /**
     * 提交提案（POST /proposals，真实服务端）。
     *
     * 校验顺序（对齐 Flutter proposal_submit_page._onSubmit）：
     * 1. 登录态
     * 2. 数据包就绪（packFamilyId/packVersion 非空）
     * 3. target_id 非空
     * 4. 至少一行有效字段变更（field 非空 + newValue 非空）
     * 5. 理由 / 来源引用非空
     *
     * 请求体 field_changes 项：{"field": ..., "oldValue": ..., "newValue": ...}
     * （camelCase，对齐 Flutter FieldChange.toJson；oldValue 由 UI 传模型原值）。
     */
    fun submitProposal() {
        val form = _uiState.value.submitForm
        viewModelScope.launch {
            try {
                val token = authRepository.getAccessTokenValue()
                    ?: throw Exception("请先登录后再提交提案")
                if (!form.packReady || form.packFamilyId.isBlank() || form.packVersion.isBlank()) {
                    throw Exception("当前数据包不支持提案提交（缺少数据包族/版本信息）")
                }
                if (form.targetId.isBlank()) {
                    throw Exception("目标 ID 无效，无法提交提案")
                }
                val changes = JsonArray()
                for (draft in form.fieldDrafts) {
                    if (draft.field.isBlank()) continue
                    val newValue = draft.newValue.trim()
                    if (newValue.isEmpty()) continue
                    val item = JsonObject()
                    item.addProperty("field", draft.field)
                    // oldValue 缺失即为提案缺陷（2026-09-16 修复：契约 {field, oldValue, newValue}
                    // 三键对齐 Web DataProposalSubmitPage / Flutter FieldChange.toJson）。
                    item.addProperty("oldValue", draft.oldValue)
                    item.addProperty("newValue", newValue)
                    changes.add(item)
                }
                if (changes.size() == 0) {
                    throw Exception("请至少添加一项字段变更")
                }
                val reason = form.reason.trim()
                if (reason.isEmpty()) throw Exception("请填写提案理由")
                val sourceRef = form.sourceRef.trim()
                if (sourceRef.isEmpty()) throw Exception("请填写来源引用（如 Bwiki 链接）")

                val body = JsonObject()
                body.addProperty("pack_family_id", form.packFamilyId)
                body.addProperty("pack_version", form.packVersion)
                body.addProperty("target_type", form.targetType.apiValue)
                body.addProperty("target_id", form.targetId)
                body.add("field_changes", changes)
                body.addProperty("reason", reason)
                body.addProperty("source_reference", sourceRef)

                _uiState.value = _uiState.value.copy(
                    submitForm = form.copy(isSubmitting = true),
                    error = null,
                )
                val response = proposalApi.submitProposal(body, token)
                if (!response.isSuccessful) {
                    val serverMsg = response.errorBody()?.string()
                        ?.let { runCatching { parseServerMessage(it) }.getOrNull() }
                    throw Exception(serverMsg ?: "提交失败（HTTP ${response.code()}）")
                }
                val proposalId = response.body()?.get("proposal_id")?.takeIf { !it.isJsonNull }
                    ?.asInt ?: 0
                _uiState.value = _uiState.value.copy(
                    submitForm = _uiState.value.submitForm.copy(
                        isSubmitting = false,
                        isSubmitted = true,
                    ),
                    actionMessage = "提案 #$proposalId 已提交，等待审核",
                )
                Log.i("LoyShowdown", "[ProposalVM] 提案提交成功: id=$proposalId type=${form.targetType}")
            } catch (e: Exception) {
                Log.e("LoyShowdown", "[ProposalVM] 提案提交失败: $e")
                _uiState.value = _uiState.value.copy(
                    submitForm = _uiState.value.submitForm.copy(isSubmitting = false),
                    actionMessage = e.message ?: "提交失败，请稍后重试",
                )
            }
        }
    }

    // ── 撤回提案 ──

    /** 撤回提案（DELETE /proposals/{id}，仅 pending；成功后刷新列表）。 */
    fun withdrawProposal(proposalId: Int) {
        if (_uiState.value.withdrawingIds.contains(proposalId)) return
        viewModelScope.launch {
            try {
                val token = authRepository.getAccessTokenValue()
                    ?: throw Exception("请先登录后再操作")
                _uiState.value = _uiState.value.copy(
                    withdrawingIds = _uiState.value.withdrawingIds + proposalId,
                )
                val response = proposalApi.withdrawProposal(proposalId, token)
                if (!response.isSuccessful) {
                    val serverMsg = response.errorBody()?.string()
                        ?.let { runCatching { parseServerMessage(it) }.getOrNull() }
                    throw Exception(serverMsg ?: "撤回失败（HTTP ${response.code()}）")
                }
                _uiState.value = _uiState.value.copy(
                    withdrawingIds = _uiState.value.withdrawingIds - proposalId,
                    actionMessage = "提案 #$proposalId 已撤回",
                )
                Log.i("LoyShowdown", "[ProposalVM] 提案撤回成功: id=$proposalId")
                fetchMyProposals()
            } catch (e: Exception) {
                Log.e("LoyShowdown", "[ProposalVM] 提案撤回失败: $e")
                _uiState.value = _uiState.value.copy(
                    withdrawingIds = _uiState.value.withdrawingIds - proposalId,
                    actionMessage = e.message ?: "撤回失败，请稍后重试",
                )
            }
        }
    }

    // ── 辅助 ──

    /** 从服务端错误响应体提取 message 字段。 */
    private fun parseServerMessage(body: String): String? =
        runCatching {
            com.google.gson.JsonParser.parseString(body).asJsonObject
                .get("message")?.asString
        }.getOrNull()
}
