package com.loyshowdown.core.data.model

import com.loyshowdown.core.data.model.TypeChartAnalyzer.Relation

/**
 * 队友推荐纯函数引擎（2026-09-16 对齐 Flutter application/teammate_recommender.dart
 * recommendOne；缺口标签引擎 + 定位/属性双维打分，无 UI / 网络依赖，可单测）。
 *
 * 推荐标准优先级（按重要性，与参考端一致）：
 * 1. 补充**定位缺口**，仅 4 类——联攻（TeamRole.JointOffense）、联防（JointDefense）、
 *    拦截位（PetPosition.Interceptor）、倾泻位（markClearCount==0）；拦截位与倾泻位
 *    权重最高且相等。
 * 2. 补充**属性短板**，按队伍倾向二选一：攻向队伍补打击面、受向（含均衡）队伍补
 *    致命弱点抗性（[isOffensiveTeam] 判定；致命弱点阈值 = 队伍 <4 时全员被克制才算）。
 * 3. 满足前两者的候选中，强度梯度更靠前优先（胜率 0.5 + 归一化使用率 0.5，
 *    对齐参考端 calculateCompositeScore）；无梯度数据时用有效种族值更高兜底。
 *
 * 过滤规则：仅推荐能补充至少一个缺口的候选（gapScore>0）；同家族精灵不重复推荐；
 * 「换一个」排除集按形态 UID 剔除。当前阵容为空返回 null（触发条件由调用方保证 1..5）。
 *
 * 候选配置口径（对齐参考端 createDefaultPetBuild）：候选以**无技能**的默认配置参与
 * 定位分析（与参考端 skillSlots 恒空一致），特性传形态默认特性名。
 *
 * ✅ 符合 L2-004（纯函数可脱离平台单测）、L1-016（与参考端单一实现语义对齐）
 */
object TeammateRecommender {

    // ── 打分权重（集中常量，对齐参考端 L1-007 口径） ──
    private const val W_INTERCEPT = 100   // 补齐拦截位（最高优先）
    private const val W_MARK_CLEAR = 100  // 补齐倾泻位（与拦截位同等最高优先）
    private const val W_JOINT_OFFENSE = 50  // 补齐联攻位
    private const val W_JOINT_DEFENSE = 50  // 补齐联防位
    private const val W_RESIST_FATAL = 30   // 每补一个致命弱点抗性（受向队伍）
    private const val W_COVERAGE = 5        // 每扩展一个打击面属性（攻向队伍）

    /** 强度梯度综合评分权重（对齐参考端 kWinRateWeight / kUsageRateWeight = 0.5/0.5）。 */
    private const val WIN_RATE_WEIGHT = 0.5

    /**
     * 推荐候选（VM 层组装：候选 = 图鉴形态的默认配置分析输入）。
     *
     * @param formUid 形态 ID（排除集剔除键）
     * @param familyId 家族 ID（同家族去重键）
     * @param petName 精灵名（强度梯度表索引键）
     * @param input 候选分析输入（默认配置：无技能）
     */
    data class Candidate(
        val formUid: String,
        val familyId: String,
        val petName: String,
        val input: PositionAnalysisInput,
    )

    /** 引擎推荐结果（未解析入槽配置；配置构造由调用方模板逻辑完成）。 */
    data class RecommendedTeammate(
        val formUid: String,
        val petName: String,
        /** 命中的缺口标签（拦截/倾泻/联攻/联防/X抗），供卡片展示。 */
        val gapTags: List<String>,
        /** 推荐理由（自然语言，如「补齐拦截位，补足火属性抗性」）。 */
        val reason: String,
        /** 强度梯度综合评分（0-1）；无梯度数据为 null。 */
        val compositeScore: Double?,
        /** 有效种族值总和（梯度缺失时的兜底排序依据）。 */
        val effectiveStats: Int,
    )

    /** 内部打分候选。 */
    private data class Scored(
        val candidate: Candidate,
        val rolePriority: Int,
        val gapScore: Int,
        val tierScore: Double?,
        val effectiveStats: Int,
        val tags: List<String>,
        val reason: String,
    )

    /**
     * 基于当前阵容推荐 1 个最契合的队友。
     *
     * @param chart 属性克制表（Rust FFI getFullTypeChart）
     * @param current 当前已上阵成员分析输入（1..5 只）
     * @param currentFamilyIds 当前阵容成员家族 ID 集合（同家族去重）
     * @param candidates 候选池（全图鉴默认配置输入，首领形态由调用方排除）
     * @param pop 种群基准（FALLBACK 常数与参考端 kPetPopulationStats 初始值一致）
     * @param usageByName 按精灵名索引的强度梯度使用率表；null/空时退化为有效种族值排序
     * @param excludedFormUids 「换一个」排除集（形态 ID）
     * @param typeLabel 属性英文名 → 中文标签（克制面文案用；注入避免 core/data 依赖 UI 令牌）
     */
    fun recommendOne(
        chart: Map<String, Map<String, Relation>>,
        current: List<PositionAnalysisInput>,
        currentFamilyIds: Set<String>,
        candidates: List<Candidate>,
        pop: PetPopulationStats = PetPopulationStats.FALLBACK,
        usageByName: Map<String, PetUsageEntry>? = null,
        excludedFormUids: Set<String> = emptySet(),
        typeLabel: (String) -> String = { it },
    ): RecommendedTeammate? {
        // 无阵容不做缺口分析（触发条件由调用方保证 1..5，此处再防御）。
        if (current.isEmpty()) return null

        val summary = PetPositionAnalyzer.analyzeTeamPositions(chart, current, pop)
        val weaknesses = PetPositionAnalyzer.teamWeaknessCounts(chart, current)
        val coverage = PetPositionAnalyzer.teamCoverage(chart, current)

        // 致命弱点阈值：复用 TeamWeaknessCoverage 判定（队伍 <4 时全员被克制才算）。
        val fatalThreshold = if (current.size < 4) current.size else 4
        val fatalWeaknesses = weaknesses.entries
            .filter { it.value >= fatalThreshold }
            .map { it.key }
            .toSet()

        val missingIntercept = (summary.positionCounts[PetPosition.Interceptor] ?: 0) < 1
        val missingMarkClear = summary.markClearCount == 0
        val missingJointOffense = (summary.teamRoleCounts[TeamRole.JointOffense] ?: 0) < 1
        val missingJointDefense = (summary.teamRoleCounts[TeamRole.JointDefense] ?: 0) < 1

        val offensiveTeam = isOffensiveTeam(current)

        // 梯度归一化所需最大使用次数（空表时退化为 1，不影响兜底排序）。
        val maxUsage = usageByName?.values?.maxOfOrNull { it.usageCount } ?: 1

        val scored = mutableListOf<Scored>()
        for (candidate in candidates) {
            // 同家族不重复推荐；「换一个」排除集剔除。
            if (candidate.familyId.isNotEmpty() && candidate.familyId in currentFamilyIds) continue
            if (candidate.formUid in excludedFormUids) continue

            val newMembers = current + candidate.input
            val newSummary = PetPositionAnalyzer.analyzeTeamPositions(chart, newMembers, pop)
            val newWeak = PetPositionAnalyzer.teamWeaknessCounts(chart, newMembers)
            val newCov = PetPositionAnalyzer.teamCoverage(chart, newMembers)

            // ── 定位增益（仅 4 类缺口：联攻/联防/拦截位/倾泻位） ──
            var posGain = 0
            var filledIntercept = false
            var filledMarkClear = false
            var filledJointOffense = false
            var filledJointDefense = false
            val tags = mutableListOf<String>()
            val reasons = mutableListOf<String>()
            if (missingIntercept && (newSummary.positionCounts[PetPosition.Interceptor] ?: 0) > 0) {
                posGain += W_INTERCEPT
                filledIntercept = true
                tags.add("拦截")
                reasons.add("补齐拦截位")
            }
            if (missingMarkClear && newSummary.markClearCount > 0) {
                posGain += W_MARK_CLEAR
                filledMarkClear = true
                tags.add("倾泻")
                reasons.add("补齐倾泻位")
            }
            if (missingJointOffense && (newSummary.teamRoleCounts[TeamRole.JointOffense] ?: 0) > 0) {
                posGain += W_JOINT_OFFENSE
                filledJointOffense = true
                tags.add("联攻")
                reasons.add("补齐联攻位")
            }
            if (missingJointDefense && (newSummary.teamRoleCounts[TeamRole.JointDefense] ?: 0) > 0) {
                posGain += W_JOINT_DEFENSE
                filledJointDefense = true
                tags.add("联防")
                reasons.add("补齐联防位")
            }

            // ── 属性增益（按队伍倾向二选一，不双算） ──
            var attrGain = 0
            if (offensiveTeam) {
                // 攻向队伍：只补打击面缺口。
                val newCovered = newCov.covered - coverage.covered
                if (newCovered.isNotEmpty()) {
                    attrGain += newCovered.size * W_COVERAGE
                    reasons.add("扩展" + newCovered.joinToString("/") { typeLabel(it) } + "打击面")
                }
            } else {
                // 受向队伍（含攻防均衡）：只补抗性差缺口。
                for (t in fatalWeaknesses) {
                    val before = weaknesses[t] ?: 0
                    val after = newWeak[t] ?: 0
                    if (after < before) {
                        attrGain += W_RESIST_FATAL
                        tags.add(typeLabel(t) + "抗")
                        reasons.add("补足" + typeLabel(t) + "属性抗性")
                    }
                }
            }

            // 定位角色优先级：双补(拦截+倾泻)=3 > 单补=2 > 联攻/联防=1 > 仅属性短板=0。
            val rolePriority = when {
                filledIntercept && filledMarkClear -> 3
                filledIntercept || filledMarkClear -> 2
                filledJointOffense || filledJointDefense -> 1
                else -> 0
            }

            val gapScore = posGain + attrGain
            // 必须能补充至少一个缺口才进入候选池。
            if (gapScore <= 0) continue

            val entry = usageByName?.get(candidate.petName)
            val tierScore = entry?.let { calculateCompositeScore(it, maxUsage) }
            val bs = candidate.input.baseStats
            val effectiveStats = EffectiveStatsCalculator.compute(
                hp = bs.hp, attack = bs.attack, magicAttack = bs.magicAttack,
                defense = bs.defense, magicDefense = bs.magicDefense, speed = bs.speed,
                profile = EffectiveStatsProfile.Default,
            ).total

            scored.add(
                Scored(
                    candidate = candidate,
                    rolePriority = rolePriority,
                    gapScore = gapScore,
                    tierScore = tierScore,
                    effectiveStats = effectiveStats,
                    tags = tags,
                    reason = reasons.joinToString("，"),
                ),
            )
        }

        if (scored.isEmpty()) return null

        // ── 排序：定位角色优先级 → 强度梯度（有梯度者优先且高者先） → 有效种族值 → 缺口价值 ──
        val top = scored.sortedWith(
            compareByDescending<Scored> { it.rolePriority }
                .thenComparator { a, b ->
                    val aHas = a.tierScore != null
                    val bHas = b.tierScore != null
                    when {
                        aHas != bHas -> if (aHas) -1 else 1
                        aHas -> compareValues(b.tierScore, a.tierScore)
                        else -> 0
                    }
                }
                .thenComparator { a, b -> compareValues(b.effectiveStats, a.effectiveStats) }
                .thenComparator { a, b -> compareValues(b.gapScore, a.gapScore) },
        ).first()

        return RecommendedTeammate(
            formUid = top.candidate.formUid,
            petName = top.candidate.petName,
            gapTags = top.tags,
            reason = top.reason,
            compositeScore = top.tierScore,
            effectiveStats = top.effectiveStats,
        )
    }

    /** 队伍攻防倾向：进攻能力总计 > 防御能力总计 → 攻向（补打击面），否则补抗性差。 */
    private fun isOffensiveTeam(members: List<PositionAnalysisInput>): Boolean {
        var offense = 0
        var defense = 0
        for (m in members) {
            val s = m.baseStats
            offense += s.attack + s.magicAttack
            defense += s.hp + s.defense + s.magicDefense
        }
        return offense > defense
    }

    /** 强度梯度综合评分（胜率 0.5 + 归一化使用率 0.5，对齐参考端 calculateCompositeScore）。 */
    private fun calculateCompositeScore(entry: PetUsageEntry, maxUsageCount: Int): Double {
        val normalizedUsage = if (maxUsageCount > 0) entry.usageCount.toDouble() / maxUsageCount else 0.0
        return entry.winRate * WIN_RATE_WEIGHT + normalizedUsage * (1.0 - WIN_RATE_WEIGHT)
    }
}
