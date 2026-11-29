package com.loyshowdown.feature.tools.ui.components

import com.loyshowdown.core.data.model.PetForm
import com.loyshowdown.core.data.model.TraitRatingRow

/**
 * 特性评级板纯函数（B4-4 深化批，对齐 Web traitRatingBoard.ts buildRatingBoard）。
 *
 * 全部为无副作用纯函数（F12），档位锚点与服务端 `TIER_SCORE_ANCHORS = [0,22,40,60,78,92]`
 * 同源——**改动须三端同步**（Web 文件注释已明示）。
 */
object TraitRatingBoard {

    /** 双视角（对齐 Web RatingBoardMode）：community=社区共识分档 / mine=我的评级分档。 */
    enum class RatingBoardMode { COMMUNITY, MINE }

    /** 单档分区（tier 5..1 已解锁档 + 0「暂无共识」区）。 */
    data class RatingTierSection(
        val tier: Int,
        val entries: List<TraitRatingRow>,
    )

    /** 评级板聚合结果。 */
    data class RatingBoard(
        val sections: List<RatingTierSection>,
        /** 已评数（解锁 = my_tier 非空，对齐 Web ratedCount）。 */
        val ratedCount: Int,
        /** 未评数（页尾置灰区条数）。 */
        val lockedCount: Int,
        /** 全解锁（评满触发庆祝横幅）。 */
        val allUnlocked: Boolean,
        val total: Int,
    )

    /**
     * 共识分 → 档（锚点：≥78→5 / ≥60→4 / ≥40→3 / ≥22→2 / else 1，
     * 对齐服务端 TIER_SCORE_ANCHORS 反推）。
     */
    fun scoreToTier(score: Int): Int = when {
        score >= 78 -> 5
        score >= 60 -> 4
        score >= 40 -> 3
        score >= 22 -> 2
        else -> 1
    }

    /**
     * 构建评级板（只含已解锁行，对齐 Web buildRatingBoard）：
     * - community 分档：票数 ≥10 → 共识分锚点反推；<10 票走 consensus_tier 众数兜底
     *   （贝叶斯收缩把共识分拉向先验，冷启动全挤同档）；无票/无众数 → tier 0「暂无共识」；
     * - mine 分档：直接 my_tier ?? 0；
     * - 分区按 tier 降序（5→1→0），区内按 consensus_score 降序（null 视为 -1）。
     */
    fun buildRatingBoard(rows: List<TraitRatingRow>, mode: RatingBoardMode): RatingBoard {
        val unlocked = rows.filter { it.myTier != null }
        val byTier = LinkedHashMap<Int, MutableList<TraitRatingRow>>()
        for (row in unlocked) {
            val tier = when (mode) {
                RatingBoardMode.COMMUNITY ->
                    if (row.totalVotes >= 10) {
                        row.consensusScore?.let(::scoreToTier) ?: 0
                    } else {
                        row.consensusTier ?: 0
                    }
                RatingBoardMode.MINE -> row.myTier ?: 0
            }
            byTier.getOrPut(tier) { mutableListOf() }.add(row)
        }
        val sections = byTier.entries
            .sortedByDescending { it.key }
            .map { (tier, entries) ->
                RatingTierSection(tier = tier, entries = entries.sortedByDescending { it.consensusScore ?: -1 })
            }
        return RatingBoard(
            sections = sections,
            ratedCount = unlocked.size,
            lockedCount = rows.size - unlocked.size,
            allUnlocked = rows.isNotEmpty() && unlocked.size == rows.size,
            total = rows.size,
        )
    }

    /**
     * 未评瓦片随机序（对齐 Web shuffleUnrated Fisher-Yates：进页洗牌一次防排序泄漏，
     * 投票只移出不重排——调用方持有洗牌序）。
     */
    fun <T> shuffleUnrated(rows: List<T>, rng: () -> Double = Math::random): List<T> {
        val list = rows.toMutableList()
        for (i in list.size - 1 downTo 1) {
            val j = (rng() * (i + 1)).toInt().coerceIn(0, i)
            val tmp = list[i]
            list[i] = list[j]
            list[j] = tmp
        }
        return list
    }

    /**
     * 未评池排序（2026-10-25 用户拍板，对齐 Web `orderUnratedPool`）：**爆料期特性整体
     * 置顶**（新赛季窗口优先收票），组内仍是洗牌序——爆料身份由瓦片「爆」角标公开、
     * 爆料行无共识数据，置顶不构成排序泄漏（ADR-130 口径①不破）。
     */
    fun <T> orderUnratedPool(
        rows: List<T>,
        isSpoiler: (T) -> Boolean,
        rng: () -> Double = Math::random,
    ): List<T> {
        val (spoilers, others) = shuffleUnrated(rows, rng).partition(isSpoiler)
        return spoilers + others
    }

    /** 矛盾对种类（对齐 Web suspectPairs 两规则）。 */
    enum class SuspectKind { LEADER, PREFIX }

    /** 疑似评反对（纯提示，无一键改票——对齐 Web）。 */
    data class SuspectPair(val kind: SuspectKind, val higher: String, val lower: String)

    /**
     * 一致性校验（B4-4，对齐 Web suspectPairs useMemo）：**我的评级内部结构性矛盾**——
     * - leader 对：首领化形态的特性被评低于同家族最高阶基础形态的特性（首领化是升级）；
     * - prefix 对：「完全X」被评低于「X」（同档不提示，仅更低存疑）。
     */
    fun computeSuspectPairs(rows: List<TraitRatingRow>, forms: List<PetForm>): List<SuspectPair> {
        val myTier = rows.associate { it.traitName to it.myTier }
        val pairs = mutableListOf<SuspectPair>()

        fun pushIf(kind: SuspectKind, higher: String, lower: String) {
            val h = myTier[higher] ?: return
            val l = myTier[lower] ?: return
            if (h < l) pairs.add(SuspectPair(kind, higher, lower))
        }

        // ① leader 对：家族内非首领最高阶带特性形态为 base，首领化 trait ≠ base trait 才比。
        val families = forms.filter { it.familyId.isNotEmpty() }.groupBy { it.familyId }
        for ((_, members) in families) {
            val base = members
                .filter { it.formType != "leader" && !it.traitName.isNullOrBlank() }
                .maxByOrNull { it.evolutionStage } ?: continue
            members.filter { it.formType == "leader" && it.traitName != base.traitName }.forEach { leader ->
                pushIf(SuspectKind.LEADER, leader.traitName!!, base.traitName!!)
            }
        }

        // ② prefix 对：「完全X」vs「X」。
        for ((name, _) in myTier) {
            if (name.startsWith("完全") && name.length > 2) {
                val plain = name.drop(2)
                if (myTier.containsKey(plain)) pushIf(SuspectKind.PREFIX, name, plain)
            }
        }
        return pairs
    }
}
