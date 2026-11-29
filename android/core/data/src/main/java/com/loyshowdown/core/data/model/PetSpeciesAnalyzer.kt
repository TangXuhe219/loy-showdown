package com.loyshowdown.core.data.model

/**
 * 物种级特征筛选键（对齐 Flutter `PetFeatureFilter` / Web `FeatureKey` 六值语义）。
 *
 * 仅承载语义，不含文案：文案由各端自行映射（Android 图鉴页取 `strings.xml` 的
 * `pet_feature_*`，选择弹层位于 core/ui（无资源目录）故硬编码中文）。
 */
enum class PetSpeciesFeature {
    Any,
    NoEvolution,
    HighestStage,
    MultiForm,
    BranchEvolution,
    LeaderForm,
}

/**
 * 物种级分析结果（图鉴页与精灵选择弹层共用的派生视图）。
 *
 * 对齐 Flutter `Pet` 模型 + 家族分析派生属性（`pet_provider.dart`）。
 * 2026-09-18 抽出：`PetSelectSheet`（core/ui）补齐特性筛选需与图鉴页同源判定，
 * 若在 core/ui 复制一份家族分析即违反 L2-011。
 *
 * @property pokedexNo 图鉴编号（物种主键）
 * @property defaultForm 默认常驻形态（网格展示 / 排序 / 类型判定代表）
 * @property isHighestStage 是否进化链最高阶
 * @property hasBranchEvolution 是否属于分支进化链
 * @property hasMultipleForms 是否有多形态（不含首领形态）
 * @property hasLeaderForm 是否有首领形态
 */
data class SpeciesAnalysis(
    val pokedexNo: Int,
    val defaultForm: PetForm,
    val isHighestStage: Boolean,
    val hasBranchEvolution: Boolean,
    val hasMultipleForms: Boolean,
    val hasLeaderForm: Boolean,
) {
    /**
     * 该物种是否命中特征（对齐 Flutter `matchPetFeature`）。
     *
     * - 不可进化 = 无进化来源 且 自己就是最高阶（最终进化形态 / 有首领形态 / 独立精灵）；
     *   首领形态属战斗中临时进化，不计入永久进化链。
     */
    fun matches(feature: PetSpeciesFeature): Boolean = when (feature) {
        PetSpeciesFeature.Any -> true
        PetSpeciesFeature.NoEvolution -> defaultForm.evolvesFromUid == null && isHighestStage
        PetSpeciesFeature.HighestStage -> isHighestStage
        PetSpeciesFeature.MultiForm -> hasMultipleForms
        PetSpeciesFeature.BranchEvolution -> hasBranchEvolution
        PetSpeciesFeature.LeaderForm -> hasLeaderForm
    }
}

/**
 * 物种级进化链分析（Android 端「最高阶 / 特征筛选」判定的**单一真相源**）。
 *
 * 对齐 Flutter 参考端 `lib/providers/pet_provider.dart` 的家族分析（验收基准）。
 *
 * 语义依据（2026-09-03 用户确认）：
 * - **常驻最高阶** = 同 `familyId` 普通进化链的常驻顶点
 *   （如 `family_41`：小草虫 st1 → 草衣虫 st2 → 花衣蝶 st3，顶点 = 花衣蝶）；
 * - **首领形态**（`form_type` 以 `leader` 结尾）= 对战内临时进化最终形态，**本身不计入**常驻最高阶；
 *   但「某物种含首领形态」意味着该物种处于链顶 → 该物种**整体**计入最高阶
 *   （对齐 Flutter `highestNos = pets.where(stage == maxStage || hasLeaderForm)`）。
 *
 * 空 `familyId` 物种不参与家族分析 → 恒非最高阶（对齐 Flutter `if (fid.isEmpty) continue`）。
 *
 * 2026-09-14 抽出（用户报告 Bug：技能图鉴「仅显示最高阶」默认开启仍出现非最高阶形态）：
 * 该 Bug 的根因正是「最高阶」判定在各处各写一套、口径分叉（按图鉴条目 id 分组 vs 按进化链
 * `familyId` 分组；学习者子集内取 max vs 全量图鉴取 max；未排除首领形态）。
 * 现收敛为本对象，由 [PetListViewModel 特征筛选][com.loyshowdown.feature.tools.viewmodel.PetListViewModel]
 * 与 `SkillDetailViewModel` 学习者过滤共用。
 *
 * ✅ 符合 L1-016（单一真相源派生）、L2-004（纯函数，可脱离平台单测）
 */
object PetSpeciesAnalyzer {

    /** 物种（pokedexNo ∈ 进化链）聚合视图。 */
    private data class Species(
        val pokedexNo: Int,
        val familyId: String,
        /** 默认常驻形态的 evolutionStage（对齐 Flutter `Pet.evolutionStage`）。 */
        val stage: Int,
        /** 该物种是否存在首领形态（首领由链顶进化而来 → 物种计入最高阶）。 */
        val hasLeaderForm: Boolean,
    )

    /**
     * 物种（pokedexNo）的默认常驻形态。
     *
     * 对齐 Flutter `Pet.defaultForm`：优先 `form_type == "default"`，同类型按 id 升序兜底；
     * 物种仅有首领形态时退化为任意形态。
     *
     * @param forms 同一 pokedexNo 下的全部形态
     * @return 默认常驻形态；[forms] 为空时返回 null
     */
    fun defaultFormOf(forms: List<PetForm>): PetForm? {
        val normalForms = forms.filter { !it.isLeaderForm }
        return normalForms.sortedWith(
            compareBy({ if (it.formType == "default") 0 else 1 }, { it.id }),
        ).firstOrNull() ?: forms.firstOrNull()
    }

    /**
     * 计算「最高阶」物种（pokedexNo）集合。
     *
     * 步骤（对齐 Flutter `pet_provider` L92-133 家族分析）：
     * 1. 按 `pokedexNo` 聚合成物种，取 [defaultFormOf] 的 `evolutionStage` 作为物种阶段；
     * 2. 按**非空** `familyId` 分组成进化链，取链内最大阶段 `maxStage`；
     * 3. 链内「阶段 == maxStage」或「含首领形态」的物种计入最高阶。
     *
     * @param allPets 全量图鉴形态（`PetRepository.getAllPets()`，594 形态 / 442 物种）。
     *   必须传**全量**而非学习者子集——否则链内其它物种缺失、max 判错（本 Bug 根因之一）。
     * @return 最高阶物种的 pokedexNo 集合
     */
    fun highestStagePokedexNos(allPets: List<PetForm>): Set<Int> {
        val species = allPets.groupBy { it.pokedexNo }.mapNotNull { (no, forms) ->
            val defaultForm = defaultFormOf(forms) ?: return@mapNotNull null
            Species(
                pokedexNo = no,
                familyId = defaultForm.familyId,
                stage = defaultForm.evolutionStage,
                hasLeaderForm = forms.any { it.isLeaderForm },
            )
        }
        val highest = mutableSetOf<Int>()
        species
            .filter { it.familyId.isNotEmpty() }
            .groupBy { it.familyId }
            .forEach { (_, chain) ->
                val maxStage = chain.maxOf { it.stage }
                chain.forEach { s ->
                    if (s.stage == maxStage || s.hasLeaderForm) highest += s.pokedexNo
                }
            }
        return highest
    }

    /**
     * 从全量图鉴聚合出物种级分析列表（按 `pokedexNo` 升序）。
     *
     * 步骤（对齐 Flutter `pet_provider` 家族分析）：
     * 1. 按 `pokedexNo` 分组聚合为物种，取 [defaultFormOf] 作为展示/排序/类型判定代表；
     *    `hasMultipleForms` = 非首领形态数 > 1（首领不计入多形态）；
     * 2. 复用 [highestStagePokedexNos] 得到「最高阶」物种集合；
     * 3. 分支进化 = 同 `familyId` 内某非空 `evolvesFromUid` 被 **≥2 个物种**引用
     *    （如翠顶夫人 / 黑羽夫人同源于一阶形态）；空 `familyId` 不参与家族分析。
     *
     * 2026-09-18 抽出：`PetSelectSheet`（core/ui）与图鉴页需同源判定，避免各写一套（L2-011）。
     *
     * 为什么要物种级聚合（2026-08-30 对齐 Flutter）：直接展示全部形态会让同一物种出现多张卡片
     * （含 `sprite_url` 缺失的首领形态），且「多形态 / 最高阶」等特征语义本身是物种级而非形态级。
     *
     * @param allPets 全量图鉴形态（`PetRepository.getAllPets()`）。
     *   必须传全量——传子集会导致链内其它物种缺失、[highestStagePokedexNos] 判错。
     */
    fun analyzeSpecies(allPets: List<PetForm>): List<SpeciesAnalysis> {
        val highestNos = highestStagePokedexNos(allPets)
        val draft = allPets.groupBy { it.pokedexNo }.mapNotNull { (no, forms) ->
            val defaultForm = defaultFormOf(forms) ?: return@mapNotNull null
            SpeciesAnalysis(
                pokedexNo = no,
                defaultForm = defaultForm,
                isHighestStage = no in highestNos,
                hasBranchEvolution = false, // 下方家族分析统一赋值
                hasMultipleForms = forms.count { !it.isLeaderForm } > 1,
                hasLeaderForm = forms.any { it.isLeaderForm },
            )
        }.sortedBy { it.pokedexNo }

        // 分支进化：同家族内某非空 evolvesFromUid 被 >=2 个物种引用（空 familyId 不参与）。
        val branchFamilies = mutableSetOf<String>()
        draft
            .filter { it.defaultForm.familyId.isNotEmpty() }
            .groupBy { it.defaultForm.familyId }
            .forEach { (familyId, species) ->
                val fromCount = mutableMapOf<String, Int>()
                species.forEach { s ->
                    val fromUid = s.defaultForm.evolvesFromUid
                    if (fromUid != null) fromCount[fromUid] = (fromCount[fromUid] ?: 0) + 1
                }
                if (fromCount.values.any { it >= 2 }) branchFamilies += familyId
            }

        return draft.map { s ->
            s.copy(hasBranchEvolution = s.defaultForm.familyId in branchFamilies)
        }
    }

    /**
     * 命中指定特征的物种 `pokedexNo` 集合。
     *
     * 供「按形态行筛选、但判定口径为物种级」的消费方使用（如精灵选择弹层）。
     *
     * @param allPets 全量图鉴形态（见 [analyzeSpecies]）
     */
    fun featurePokedexNos(
        allPets: List<PetForm>,
        feature: PetSpeciesFeature,
    ): Set<Int> = analyzeSpecies(allPets)
        .filter { it.matches(feature) }
        .map { it.pokedexNo }
        .toSet()
}
