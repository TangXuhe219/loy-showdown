package com.loyshowdown.core.data.model

/**
 * 多条件筛选命中字段类型（对齐 Flutter MultiConditionHitField）。
 *
 * Android 简化：仅覆盖名称/属性/特性/技能名字段；特性描述与技能描述命中也
 * 复用名称枚举（TraitName / SkillName）标记——UI 维度 chip 只关心命中维度，
 * 描述文本由 MultiMatchResult.traitDescription / hitSkills 承载（2026-09-03）。
 *
 * 每个值携带 UI 展示用的中文标签（对齐 Flutter label 语义），
 * 卡片「命中维度」chip 渲染时逐字段输出（如「属性」「特性」「技能」）。
 */
enum class MultiConditionHitField(val label: String) {
    /** 命中精灵名（petName）— 主卡命中。 */
    PetName("精灵名"),

    /** 命中形态名（formName）— 主卡命中。 */
    FormName("形态名"),

    /** 命中主/副属性（英文枚举名或中文标签，如「草」/「grass」）。 */
    TypeName("属性"),

    /** 命中特性名（traitName）。 */
    TraitName("特性"),

    /** 命中技能名（技能池懒加载倒排匹配，见 ViewModel.skillHitFormUidsFor）。 */
    SkillName("技能"),
}

/**
 * 单个关键词在某精灵形态上的命中信息（对齐 Flutter _FormKeywordMatch 语义）。
 *
 * @param keyword 命中的关键词（原始输入，去空去重后）
 * @param hitFields 该关键词命中的字段类型列表（同一关键词可同时命中多个维度，
 *   如「草」同时命中主属性与技能名；UI 逐字段渲染维度标签，去重后合并展示）
 */
data class KeywordHit(
    val keyword: String,
    val hitFields: List<MultiConditionHitField>,
)

/**
 * 单个精灵形态的多条件命中结果（对齐 Flutter MultiConditionPetFormMatch 主卡语义）。
 *
 * @param pet 命中的精灵形态（主卡展示与点击跳转用）
 * @param matchedKeywords 该形态命中的关键词列表（仅含命中的词，未命中的词不在此列）
 * @param matchedKeywordCount 该形态命中的关键词总数（跨所有字段，决定分组）
 * @param totalKeywordCount 用户输入的关键词总数（去重后）
 * @param traitDescription 特性描述（对齐 Flutter traitResult；2026-09-03 起由预取
 *   缓存直接提供——多条件搜索一旦执行即全量缓存唯一特性名 → 描述，UI 特性子卡恒可展示）
 * @param hitSkills 命中技能列表（对齐 Flutter skillResults；该形态技能池 ∩ 名称或
 *   描述含任一关键词，2026-09-03 起含描述命中；UI 渲染技能子卡并支持点击跳技能详情）
 */
data class MultiMatchResult(
    val pet: PetForm,
    val matchedKeywords: List<KeywordHit>,
    val matchedKeywordCount: Int,
    val totalKeywordCount: Int,
    val traitDescription: String? = null,
    val hitSkills: List<Skill> = emptyList(),
) {
    /** 是否全命中（所有关键词都在该形态上命中）。 */
    val isFullMatch: Boolean get() = matchedKeywordCount == totalKeywordCount
}

/**
 * 匹配度分组（对齐 Flutter MultiConditionMatchGroup）。
 *
 * 同一 [matchedKeywordCount] 的所有结果归入同一分组，
 * 排序规则：命中数越大越靠前（全命中组优先）。
 */
data class MultiConditionMatchGroup(
    val matchedKeywordCount: Int,
    val totalKeywordCount: Int,
    val results: List<MultiMatchResult>,
) {
    /** 本分组精灵数（分组标签栏「数量」展示用）。 */
    val resultCount: Int get() = results.size

    /** 是否全命中分组。 */
    val isFullMatch: Boolean get() = matchedKeywordCount == totalKeywordCount

    /** 分组标题（如「全命中 2/2」/「部分命中 1/2」，对齐 Flutter group.title）。 */
    val title: String
        get() = if (isFullMatch) {
            "全命中 $matchedKeywordCount/$totalKeywordCount"
        } else {
            "部分命中 $matchedKeywordCount/$totalKeywordCount"
        }
}

/**
 * 多条件筛选结果容器（对齐 Flutter MultiConditionSearchResults）。
 *
 * 承载所有匹配度分组，按命中数降序排列；页面层依次渲染分组标签栏 + 分组列表。
 */
data class MultiConditionSearchResults(
    val groups: List<MultiConditionMatchGroup> = emptyList(),
) {
    /** 总精灵数（所有分组合计）。 */
    val totalCount: Int get() = groups.sumOf { it.resultCount }

    /** 是否为空。 */
    val isEmpty: Boolean get() = totalCount == 0
}
