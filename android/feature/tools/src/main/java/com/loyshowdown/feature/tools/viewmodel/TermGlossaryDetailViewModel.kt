package com.loyshowdown.feature.tools.viewmodel

import android.util.Log
import androidx.lifecycle.ViewModel
import androidx.lifecycle.viewModelScope
import com.loyshowdown.core.data.constants.SkillAssetMap
import com.loyshowdown.core.data.model.PetForm
import com.loyshowdown.core.data.model.PetSpeciesAnalyzer
import com.loyshowdown.core.data.model.Skill
import com.loyshowdown.core.data.model.SkillEffect
import com.loyshowdown.core.data.model.TermGlossary
import com.loyshowdown.core.data.model.TraitEffect
import com.loyshowdown.core.data.repository.PetRepository
import dagger.hilt.android.lifecycle.HiltViewModel
import javax.inject.Inject
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.launch

/**
 * 术语详情 ViewModel — 管理单个术语的加载、关联精灵/技能反向查找。
 *
 * 反向查找（P0-7，2026-09-01 建立；2026-09-14 补全至 Flutter v52 全口径）：
 * 逐项对齐参考端 `lib/providers/term_related_provider.dart`：
 * - **关键词三轨道**（[buildRules]）：轨道 1 标记 `<desc_id=N>`（术语 officialDescId 非空时）
 *   + `<term_uid=uid>`；轨道 2 术语名词 `term.term`（≥2 字且含中文，不用 alias）；
 *   轨道 3 仅 buff/debuff 术语的「方向性核心关键词」（"物攻增加" → "物攻+" / "物攻-"）
 * - **匹配语义**（[MatchRules.matches]）：先遍历标记轨、再遍历关键词轨，任一 `contains` 即命中
 * - **精灵**（[findRelatedPets]）：先按物种（pokedexNo）做最高阶过滤（v49），再按精灵名分组
 *   还原「普通形态（isPrimaryForm 过滤）+ 首领形态（豁免过滤）」两趟遍历；
 *   多效果容器特性（`isEffectContainer && effects.isNotEmpty()`）按单条 effectText 匹配并
 *   经 [RelatedPetUi.matchedEffect] 透出，普通特性按整条 trait.description 匹配
 * - **技能**（[findRelatedSkills]）：与特性对称 —— 容器技能按单条 effectText 匹配，
 *   普通技能按整条 skill.description 匹配（**不匹配技能名**，对齐 Flutter）
 * - 匹配失败/异常降级为空列表，不阻塞术语详情展示
 *
 * ✅ 符合 L2-015~018（Kotlin 编码：ViewModel + StateFlow、非阻塞协程）
 */
@HiltViewModel
class TermGlossaryDetailViewModel @Inject constructor(
    private val petRepository: PetRepository,
) : ViewModel() {

    /** 关联精灵（特性描述命中术语；容器特性附命中单条效果）。 */
    data class RelatedPetUi(
        /** 形态 uid（路由 pets/{uid} 参数）。 */
        val uid: String,
        val petName: String,
        val formName: String,
        val pokedexNo: Int,
        val traitName: String?,
        /** "leader" = 首领形态（普通形态主过滤已应用）。 */
        val formType: String,
        /** 精灵立绘拼音（[PetForm.spritePinyin] 计算属性，供 PetSpriteImage 加载）。 */
        val spritePinyin: String? = null,
        /** 主属性英文枚举名（属性图标识用）。 */
        val primaryType: String = "normal",
        /** 副属性英文枚举名；无副属性为 null。 */
        val secondaryType: String? = null,
        /** 容器特性命中的单条效果（普通特性为 null，对齐 Flutter matchedEffect）。 */
        val matchedEffect: TraitEffect? = null,
    )

    /** 关联技能（技能描述命中术语；容器技能附命中单条效果）。 */
    data class RelatedSkillUi(
        val id: Int,
        val name: String,
        val type: String,
        val category: String,
        /** 技能描述原文（卡片描述预览用，对齐 Flutter _RelatedSkillCard）。 */
        val description: String = "",
        /** 技能图标拼音（SkillAssetMap 按技能名解析）。 */
        val skillPinyin: String? = null,
        /** 容器技能命中的单条效果（普通技能为 null）。 */
        val matchedEffect: SkillEffect? = null,
    )

    /** UI 状态：加载中、术语详情、相关术语、关联精灵/技能、错误信息 */
    data class UiState(
        val isLoading: Boolean = true,
        val term: TermGlossary? = null,
        val relatedTerms: List<TermGlossary> = emptyList(),
        val relatedPets: List<RelatedPetUi> = emptyList(),
        val relatedSkills: List<RelatedSkillUi> = emptyList(),
        val error: String? = null,
    )

    private val _uiState = MutableStateFlow(UiState())
    val uiState: StateFlow<UiState> = _uiState.asStateFlow()

    /**
     * 加载指定 uid 的术语 + 关联精灵/技能反向查找。
     *
     * 双保险：FFI/网络异常时返回空状态，不阻塞 UI。
     */
    fun loadTerm(uid: String) {
        viewModelScope.launch {
            _uiState.value = UiState(isLoading = true)
            try {
                petRepository.initialize()
                val term = petRepository.getTermByUid(uid)
                if (term == null) {
                    _uiState.value = UiState(isLoading = false)
                    return@launch
                }
                // 反向查找（失败降级为空列表，不阻塞术语展示）。
                val rules = buildRules(term)
                val relatedPets = if (rules.isEmpty) emptyList() else {
                    runCatching { findRelatedPets(rules) }.getOrElse {
                        Log.w("LoyShowdown", "[TermDetailVM] 关联精灵查找失败: $it")
                        emptyList()
                    }
                }
                val relatedSkills = if (rules.isEmpty) emptyList() else {
                    runCatching { findRelatedSkills(rules) }.getOrElse {
                        Log.w("LoyShowdown", "[TermDetailVM] 关联技能查找失败: $it")
                        emptyList()
                    }
                }
                _uiState.value = UiState(
                    isLoading = false,
                    term = term,
                    relatedTerms = term.relatedUids.mapNotNull { petRepository.getTermByUid(it) },
                    relatedPets = relatedPets,
                    relatedSkills = relatedSkills,
                )
                Log.i("LoyShowdown", "[TermDetailVM] 加载完成: 精灵=${relatedPets.size}, 技能=${relatedSkills.size}")
            } catch (e: Exception) {
                _uiState.value = UiState(
                    isLoading = false,
                    error = e.message,
                )
            }
        }
    }

    // ── 反向查找（对齐 Flutter term_related_provider 轨道 1+2+3） ──

    /**
     * 构建匹配规则（轨道 1 标记 + 轨道 2 术语名词 + 轨道 3 方向性核心关键词）。
     *
     * - 轨道 1：`<desc_id=N>` 仅在 [TermGlossary.officialDescId] 非空时加入（技能/精灵描述
     *   实际使用该形态）；`<term_uid=uid>` 恒加入
     * - 轨道 2：术语名词本身 ≥2 字且含中文（对齐 Flutter v49 的 `containsChinese` 判定，
     *   不使用 alias）
     * - 轨道 3：仅 buff/debuff 术语，把"物攻增加"这类带方向后缀的名词拆成"物攻+" / "物攻-"
     *   等方向关键词（见 [extractDirectionalCoreKeywords]），提升对描述文本的命中率
     */
    private fun buildRules(term: TermGlossary): MatchRules {
        val markers = buildList {
            term.officialDescId?.let { add("<desc_id=$it>") }
            add("<term_uid=${term.uid}>")
        }
        // 去重 + 保序（对齐 Flutter 的 Set<String> 语义）
        val textKeywords = LinkedHashSet<String>()
        if (term.term.length >= 2 && term.term.any { it.isChineseChar() }) {
            textKeywords.add(term.term)
        }
        if (term.displayGroup == "buff" || term.displayGroup == "debuff") {
            for (keyword in extractDirectionalCoreKeywords(term.term)) {
                if (keyword.length >= 2 && keyword.any { it.isChineseChar() }) {
                    textKeywords.add(keyword)
                }
            }
        }
        return MatchRules(markers = markers, textKeywords = textKeywords)
    }

    /**
     * 精灵反向查找（对齐 Flutter v49/v50）：
     * 最高阶物种过滤 → 普通形态（isPrimaryForm）→ 首领形态（豁免过滤）。
     *
     * Android [PetRepository.getAllPets] 返回扁平 `List<PetForm>`，需按精灵名分组
     * 还原参考端「物种 → forms / leaderForms」的两层遍历结构。
     */
    private suspend fun findRelatedPets(rules: MatchRules): List<RelatedPetUi> {
        val allPets = petRepository.getAllPets()
        // 最高阶过滤：对齐 Flutter `pet.isHighestStage`（物种级），必须传全量形态列表。
        val highestStageNos = PetSpeciesAnalyzer.highestStagePokedexNos(allPets)
        val result = mutableListOf<RelatedPetUi>()
        val seen = mutableSetOf<String>()
        for ((_, forms) in allPets.groupBy { it.petName }) {
            if (forms.none { it.pokedexNo in highestStageNos }) continue
            // 普通形态：仅主默认形态（变种形态跳过）。
            for (form in forms) {
                if (form.formType.endsWith("leader") || !form.isPrimaryForm) continue
                collectPet(form, rules, seen, result)
            }
            // 首领形态：不应用 isPrimaryForm 过滤（其 isPrimaryForm 恒为 false）。
            for (form in forms) {
                if (!form.formType.endsWith("leader")) continue
                collectPet(form, rules, seen, result)
            }
        }
        return result
    }

    /**
     * 单个形态的特性命中判定（普通特性 / 多效果容器特性两条分支，对齐 Flutter v50）。
     *
     * 去重 key 逐字对齐参考端：
     * - 容器：`{petName}|{formUid}|{effectIndex}`（同一形态不同效果各自独立入列）
     * - 普通：`{petName}|{formUid}`
     */
    private suspend fun collectPet(
        form: PetForm,
        rules: MatchRules,
        seen: MutableSet<String>,
        out: MutableList<RelatedPetUi>,
    ) {
        val traitName = form.traitName ?: return
        val meta = runCatching { petRepository.traitMetaCached(traitName) }.getOrNull() ?: return
        // 容器特性才需要拉取分条效果（普通特性走整条描述，省一次 FFI）。
        val effects = if (meta.isEffectContainer) {
            runCatching { petRepository.traitEffectsByTraitName(traitName) }.getOrDefault(emptyList())
        } else {
            emptyList()
        }
        if (meta.isEffectContainer && effects.isNotEmpty()) {
            for (effect in effects) {
                if (!rules.matches(effect.effectText)) continue
                val key = "${form.petName}|${form.id}|${effect.effectIndex}"
                if (seen.add(key)) out.add(form.toRelatedPetUi(traitName, effect))
            }
        } else {
            if (!rules.matches(meta.description)) return
            val key = "${form.petName}|${form.id}"
            if (seen.add(key)) out.add(form.toRelatedPetUi(traitName, null))
        }
    }

    /**
     * 技能反向查找（对齐 Flutter v51，与特性机制对称）：
     * 容器技能按单条 effectText 匹配，普通技能按整条 description 匹配。
     */
    private suspend fun findRelatedSkills(rules: MatchRules): List<RelatedSkillUi> {
        val skills = petRepository.getAllSkills()
        val result = mutableListOf<RelatedSkillUi>()
        val seen = mutableSetOf<String>()
        for (skill in skills) {
            // skillUid 在 Android 侧可空（参考端恒非空），空值以 id 兜底，保证去重键稳定。
            val uid = skill.skillUid ?: "id:${skill.id}"
            if (skill.isEffectContainer && skill.effects.isNotEmpty()) {
                for (effect in skill.effects) {
                    if (!rules.matches(effect.effectText)) continue
                    val key = "$uid|${effect.effectIndex}"
                    if (seen.add(key)) result.add(skill.toRelatedSkillUi(effect))
                }
            } else {
                if (!rules.matches(skill.description)) continue
                if (seen.add(uid)) result.add(skill.toRelatedSkillUi(null))
            }
        }
        return result
    }
}

/**
 * 术语匹配规则：标记轨（`<desc_id=N>` / `<term_uid=uid>`）+ 文本关键词轨（去重保序）。
 *
 * 对齐 Flutter `_containsAnyMarkerOrKeyword`：**先遍历 markers、再遍历 textKeywords**，
 * 任一 `contains` 命中即返回 true。两条轨道皆空时恒不命中。
 */
private class MatchRules(
    private val markers: List<String>,
    private val textKeywords: Set<String>,
) {
    val isEmpty: Boolean get() = markers.isEmpty() && textKeywords.isEmpty()

    fun matches(text: String): Boolean {
        for (marker in markers) if (text.contains(marker)) return true
        for (keyword in textKeywords) if (text.contains(keyword)) return true
        return false
    }
}

/** 形态 → UI 模型（拼装立绘拼音 / 属性 / 命中效果）。 */
private fun PetForm.toRelatedPetUi(traitName: String, matchedEffect: TraitEffect?) = TermGlossaryDetailViewModel.RelatedPetUi(
    uid = id,
    petName = petName,
    formName = formName,
    pokedexNo = pokedexNo,
    traitName = traitName,
    formType = formType,
    spritePinyin = spritePinyin,
    primaryType = primaryType,
    secondaryType = secondaryType?.takeIf { it.isNotBlank() },
    matchedEffect = matchedEffect,
)

/** 技能 → UI 模型（拼装图标拼音 / 描述预览 / 命中效果）。 */
private fun Skill.toRelatedSkillUi(matchedEffect: SkillEffect?) = TermGlossaryDetailViewModel.RelatedSkillUi(
    id = id,
    name = name,
    type = type,
    category = category,
    description = description,
    skillPinyin = SkillAssetMap.getPinyin(name),
    matchedEffect = matchedEffect,
)

/**
 * 后缀 → 方向符号映射（对齐 Flutter `term_keyword_utils.dart` 的 `suffixDirMap`）。
 *
 * 必须**保序**（列表而非 Map）：按「长后缀 → 短后缀」顺序首次命中的条目即生效，
 * 否则"次数增加"会被"增加"提前截断成"次数+"。
 */
private val SUFFIX_DIR_MAP: List<Pair<String, List<String>>> = listOf(
    "百分比增加" to listOf("+"),
    "次数增加" to listOf("+"),
    "次数减少" to listOf("-"),
    "增加" to listOf("+"),
    "降低" to listOf("-"),
    "减少" to listOf("-"),
    "翻倍" to listOf("×2", "*2", "2倍"),
)

/**
 * 提取带方向性的核心关键词（对齐 Flutter `extractDirectionalCoreKeywords`）。
 *
 * 例："物攻增加" → ["物攻+"]；"闪避降低" → ["闪避-"]；"伤害翻倍" → ["伤害×2", "伤害*2", "伤害2倍"]。
 * 无后缀命中（或后缀即全词）时返回空列表。
 */
private fun extractDirectionalCoreKeywords(term: String): List<String> {
    for ((suffix, directions) in SUFFIX_DIR_MAP) {
        if (term.endsWith(suffix) && term.length > suffix.length) {
            val core = term.substring(0, term.length - suffix.length)
            if (core.isEmpty()) return emptyList()
            return directions.map { "$core$it" }
        }
    }
    return emptyList()
}

/** 中文字符判断（对齐 Flutter containsChinese：上界 0x9fa5，非 0x9fff）。 */
private fun Char.isChineseChar(): Boolean = this in '\u4e00'..'\u9fa5'
