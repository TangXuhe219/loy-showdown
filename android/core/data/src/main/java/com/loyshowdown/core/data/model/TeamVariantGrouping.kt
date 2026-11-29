package com.loyshowdown.core.data.model

/**
 * ADR-303 D4：阵容主列表聚合——固定部分相同的**随机阵容变体**合并成一张卡（纯函数，零 IO）。
 *
 * 用户口径（2026-11-09）：「有些携带随机精灵的阵容的固定精灵其实是一样的，像这类阵容其实
 * 可以放在同一个呈现，这样随机阵容也可以复用 6 固定阵容的卡片，点击之后会多一层…再点击
 * 才能看到玩家分享的具体来源阵容」。
 *
 * 语义界定（镜像 Web `teamVariantGrouping.ts`，L1-016）：
 * - **随机阵容之间**按固定部分分组（同 `fixedCompositionKey` ⇒ 一张卡，卡内多个变体）；
 * - **全固定阵容**是 6 槽完整键（`compositionKey`），与随机阵容固定部分（<6 槽）键空间
 *   天然不同 ⇒ 不与随机卡合并；其卡面样式与随机卡共用同一组件（视觉复用，非数据合并）。
 * - 键为 null（含未识别槽/纯随机队）的行各自独立成卡。
 *
 * 计数口径：卡面 usage = 变体之和；胜率 = **按「已判定局数」加权**（`Σ决定胜局/Σ已判定`），
 * 不做算术平均（假精确，L1-019）；不按 usage 加权（usage 含未判定局）。
 *
 * ✅ 符合 L2-004（纯函数，可脱离平台单测）
 */
object TeamVariantGrouping {

    /** 变体分组（一张主列表卡）。 */
    data class Group(
        /** 分组键（形态级 uid 串；不可分组行用 `solo:<key>` 兜底保证唯一）。 */
        val key: String,
        /** 全固定阵容行（可空：该固定位只被随机队用过）。 */
        val fixed: TeamCompositionEntry?,
        /** 含随机位变体（按使用次数降序）。 */
        val randomVariants: List<LineupSkeletonEntry>,
        /** 卡面固定位展示名（与 [fixedPetNames] 同源；用于头像行）。 */
        val fixedPetNames: List<String>,
        /** 卡面聚合使用次数（变体求和）。 */
        val usageCount: Int,
        /** 聚合胜率（按已判定局数加权）。 */
        val winRate: Double,
        /** 聚合玩家口径胜率（加权；无玩家样本为 null）。 */
        val winRatePlayer: Double?,
        /** 任一成员胜率充分即可展示。 */
        val winRateSufficient: Boolean,
        /** 任一成员有公开来源即亮。 */
        val hasPublicSource: Boolean,
        /** 卡内随机位数量上限（「+N 随机」角标）。 */
        val randomSlotCount: Int,
    )

    private fun rateOf(winRatePlayer: Double?, winRate: Double): Double = winRatePlayer ?: winRate

    fun group(
        entries: List<TeamCompositionEntry>,
        skeletons: List<LineupSkeletonEntry>,
    ): List<Group> {
        val builder = LinkedHashMap<String, MutableGroup>()

        fun ensure(key: String, fixedNames: List<String>): MutableGroup =
            builder.getOrPut(key) { MutableGroup(key, fixedNames) }

        // 全固定阵容：键 = compositionKey（null 落 solo 兜底，避免互相错误合并）
        for (e in entries) {
            val key = e.compositionKey ?: "solo:${e.teamIdentity}"
            val g = ensure(key, e.petNames)
            g.fixed = e
            if (e.hasPublicSource) g.hasPublicSource = true
        }
        // 随机变体：键 = fixedCompositionKey（null 落 solo 兜底，按骨架键唯一）
        for (s in skeletons) {
            val key = s.fixedCompositionKey ?: "solo:${s.skeletonKey}"
            val g = ensure(key, s.fixedPetNames)
            g.randomVariants.add(s)
            if (s.hasPublicSource) g.hasPublicSource = true
        }

        return builder.values.map { m ->
            var usage = 0
            var winSum = 0.0
            var decidedSum = 0
            var playerWeight = 0
            var playerSum = 0.0
            var sufficient = false
            var maxRandomSlots = 0

            m.fixed?.let { f ->
                usage += f.usageCount
                val decided = f.winRateDecided
                if (decided > 0) {
                    decidedSum += decided
                    winSum += rateOf(f.winRatePlayer, f.winRate) * decided
                    f.winRatePlayer?.let {
                        playerWeight += decided
                        playerSum += it * decided
                    }
                }
                if (f.winRateSufficient == true) sufficient = true
            }
            for (s in m.randomVariants) {
                usage += s.usageCount
                val decided = s.winRateDecided
                if (decided > 0) {
                    decidedSum += decided
                    winSum += rateOf(s.winRatePlayer, s.winRate) * decided
                    s.winRatePlayer?.let {
                        playerWeight += decided
                        playerSum += it * decided
                    }
                }
                if (s.winRateSufficient) sufficient = true
                if (s.randomSlots > maxRandomSlots) maxRandomSlots = s.randomSlots
            }

            Group(
                key = m.key,
                fixed = m.fixed,
                randomVariants = m.randomVariants.sortedByDescending { it.usageCount },
                fixedPetNames = m.fixedPetNames.ifEmpty {
                    m.randomVariants.firstOrNull()?.fixedPetNames ?: emptyList()
                },
                usageCount = usage,
                winRate = if (decidedSum > 0) winSum / decidedSum else 0.0,
                winRatePlayer = if (playerWeight > 0) playerSum / playerWeight else null,
                winRateSufficient = sufficient && decidedSum > 0,
                hasPublicSource = m.hasPublicSource,
                randomSlotCount = maxRandomSlots,
            )
        }.sortedByDescending { it.usageCount }
    }

    private class MutableGroup(val key: String, var fixedPetNames: List<String>) {
        var fixed: TeamCompositionEntry? = null
        val randomVariants = mutableListOf<LineupSkeletonEntry>()
        var hasPublicSource = false
    }
}
