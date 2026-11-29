package com.loyshowdown.core.data.model

/**
 * 分析数据梯度计算（纯函数，对齐 Flutter pet_tier_calculator / team_tier_calculator，
 * 2026-09-16 随 DataHub 梯度视图接入）。
 *
 * - 精灵梯度：综合评分 = 胜率 × 0.5 + 归一化使用率 × 0.5
 * - 阵容梯度：综合评分 = 贝叶斯平滑胜率 × 0.65 + 归一化使用率 × 0.35
 *   - 平滑胜率 = (winCount + 5 × prior) / (usageCount + 5)，先验 = 池内总体胜率
 *   - 动态阈值：仅 usageCount ≥ 3 参与梯度划分（其余行标「样本不足」）
 * - 百分位划分（ceil 语义）：T0 = 前 10%，T1 = 前 25%，T2 = 前 50%，T3 = 剩余
 *
 * ✅ 符合 L1-003（纯函数无 UI/IO）、L2-004（可独立单测）、L2-011（PetDataDetail/DataHub 共用）
 */

/** 梯度等级（对齐 Flutter PetTierLevel / TeamTierLevel）。 */
enum class TierLevel(val label: String) {
    T0("T0"),
    T1("T1"),
    T2("T2"),
    T3("T3"),
}

/** 精灵梯度分组（tier + 组内按综合评分降序的条目）。 */
data class PetTierGroup(val tier: TierLevel, val pets: List<PetUsageEntry>)

/** 阵容梯度分组（tier + 组内按综合评分降序的条目）。 */
data class TeamTierGroup(val tier: TierLevel, val teams: List<TeamCompositionEntry>)

object AnalyticsTierCalculator {

    /** 梯度计算池硬下限：使用次数 ≥ 3 才参与阵容梯度划分（对齐 kTeamTierMinGames）。 */
    const val TEAM_TIER_MIN_GAMES = 3

    /** 贝叶斯平滑伪计数 K（相当于 5 局平均胜率的先验）。 */
    private const val TEAM_SMOOTHING_PSEUDO_COUNT = 5

    /** 精灵综合评分中胜率的权重（剩余为归一化使用率权重）。 */
    private const val PET_WIN_RATE_WEIGHT = 0.5

    /** 阵容综合评分中平滑胜率的权重（剩余为归一化使用率权重）。 */
    private const val TEAM_WIN_RATE_WEIGHT = 0.65

    /** 百分位上界（T0 前 10% / T1 前 25% / T2 前 50% / T3 剩余，ceil 划分）。 */
    private val TIER_BOUNDS = listOf(
        TierLevel.T0 to 0.10,
        TierLevel.T1 to 0.25,
        TierLevel.T2 to 0.50,
        TierLevel.T3 to 1.00,
    )

    /** 精灵梯度综合评分（胜率×0.5 + 归一化使用率×0.5；对齐 Web calculatePetCompositeScore，
     *  本函数为评分公式的唯一 Kotlin 实现，[calculatePetTiers] 与梯度系列共用）。 */
    fun petCompositeScore(entry: PetUsageEntry, maxUsageCount: Int): Double {
        val normalized = if (maxUsageCount > 0) entry.usageCount.toDouble() / maxUsageCount else 0.0
        // ADR-176 修订：优先玩家口径胜率。
        return entry.effectiveWinRate * PET_WIN_RATE_WEIGHT + normalized * (1 - PET_WIN_RATE_WEIGHT)
    }

    /** 精灵梯度分组（对齐 calculatePetTiers；ADR-176：胜率不足样本不参与梯度）。 */
    fun calculatePetTiers(pets: List<PetUsageEntry>): List<PetTierGroup> {
        val pool = pets.filter { it.winRateSufficient != false }
        if (pool.isEmpty()) return emptyList()
        val maxUsage = pool.maxOf { it.usageCount }
        val scored = pool
            .map { p -> p to petCompositeScore(p, maxUsage) }
            .sortedByDescending { it.second }
        return groupByPercentile(scored).map { (tier, items) -> PetTierGroup(tier, items) }
    }

    /** 梯度系列数据点（ADR-133 P6）：score = 梯度综合评分（0~1）；缺席桶 = null 断线。 */
    data class TierPoint(val bucket: String, val score: Double?, val tier: TierLevel?, val usage: Int)

    /**
     * 取某精灵的梯度序列（桶序 = 传入序；ADR-133 P6，对齐 Web `tierSeriesFor`）。
     * 名字匹配：精确优先，回退 trim + 去零宽归一（查表边界归一同口径）；缺席 = null 不补零。
     */
    fun tierSeries(buckets: List<Pair<String, List<PetUsageEntry>>>, petName: String): List<TierPoint> {
        val zeroWidth = setOf(0x200b, 0x200c, 0x200d, 0xfeff)
        val norm: (String) -> String = { s -> s.trim().filter { it.code !in zeroWidth } }
        return buckets.map { (bucket, entries) ->
            val entry = entries.find { it.petName == petName }
                ?: entries.find { norm(it.petName) == norm(petName) }
            if (entry == null) {
                TierPoint(bucket, null, null, 0)
            } else {
                val maxUsage = entries.maxOfOrNull { it.usageCount } ?: 0
                val score = petCompositeScore(entry, maxUsage)
                val tier = calculatePetTiers(entries)
                    .firstOrNull { g -> g.pets.any { it.petName == entry.petName } }?.tier
                TierPoint(bucket, score, tier, entry.usageCount)
            }
        }
    }

    /** 贝叶斯平滑胜率（对齐 smoothedTeamWinRate；ADR-176：优先玩家口径）。 */
    fun smoothedTeamWinRate(entry: TeamCompositionEntry, prior: Double): Double {
        if (entry.winRatePlayer != null) return entry.winRatePlayer
        val k = TEAM_SMOOTHING_PSEUDO_COUNT.toDouble()
        return (entry.winCount + k * prior) / (entry.usageCount + k)
    }

    /** 平滑先验 = 池内（usageCount ≥ [TEAM_TIER_MIN_GAMES] 且胜率样本充分）加权总胜率。 */
    fun teamTierPoolPrior(teams: List<TeamCompositionEntry>): Double {
        val pool = teams.filter { it.usageCount >= TEAM_TIER_MIN_GAMES && it.winRateSufficient != false }
        val totalWins = pool.sumOf { (it.winRatePlayer ?: it.winRate) * it.usageCount }
        val totalGames = pool.sumOf { it.usageCount }
        return if (totalGames > 0) totalWins / totalGames else 0.5
    }

    /** 阵容梯度分组（对齐 calculateTeamTiers；ADR-176：胜率不足样本不参与梯度）。 */
    fun calculateTeamTiers(teams: List<TeamCompositionEntry>): List<TeamTierGroup> {
        val pool = teams.filter { it.usageCount >= TEAM_TIER_MIN_GAMES && it.winRateSufficient != false }
        if (pool.isEmpty()) return emptyList()
        val prior = teamTierPoolPrior(pool)
        val maxUsage = pool.maxOf { it.usageCount }
        val scored = pool
            .map { t ->
                val smoothed = smoothedTeamWinRate(t, prior)
                val normalized = if (maxUsage > 0) t.usageCount.toDouble() / maxUsage else 0.0
                t to (smoothed * TEAM_WIN_RATE_WEIGHT + normalized * (1 - TEAM_WIN_RATE_WEIGHT))
            }
            .sortedByDescending { it.second }
        return groupByPercentile(scored).map { (tier, items) -> TeamTierGroup(tier, items) }
    }

    /** 阵容 identity → 梯度 查表（对齐 buildTeamTierMap；未入池条目不在表中 → 行标「样本不足」）。 */
    fun buildTeamTierMap(teams: List<TeamCompositionEntry>): Map<String, TierLevel> =
        calculateTeamTiers(teams)
            .flatMap { group -> group.teams.map { it.teamIdentity to group.tier } }
            .toMap()

    /**
     * 百分位分组（内部）：scored 已按评分降序，按 ceil 上界切分，跳过空区间，
     * 对齐 Flutter groupByPercentile。
     */
    private fun <T> groupByPercentile(scored: List<Pair<T, Double>>): List<Pair<TierLevel, List<T>>> {
        val groups = mutableListOf<Pair<TierLevel, List<T>>>()
        var startIdx = 0
        for ((tier, upperBound) in TIER_BOUNDS) {
            val endIdx = kotlin.math.ceil(scored.size * upperBound).toInt().coerceAtMost(scored.size)
            if (endIdx <= startIdx) continue
            val items = scored.subList(startIdx, endIdx).map { it.first }
            if (items.isNotEmpty()) groups.add(tier to items)
            startIdx = endIdx
        }
        return groups
    }
}
