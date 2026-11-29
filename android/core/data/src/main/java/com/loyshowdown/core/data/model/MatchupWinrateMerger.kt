package com.loyshowdown.core.data.model

/**
 * 对位胜率「并入链最高阶」合并器（2026-09-21 · 用户裁决；对齐 Web `core/matchupWinrate.ts`）。
 *
 * ## 为什么需要
 * `GET /analytics/matchups` 按**对局记录中的原始精灵名**聚合，记录里会出现低阶物种名
 * （草衣虫、小浣蛋…），使对位胜率出现「最高阶与低阶并列」。用户裁定：
 * > 「合并没有问题，都合并到最高阶，因为实战的时候基本不会有人真的携带非最高阶的精灵，
 * >  如果出现了非最高阶的精灵大部分时候都是由于受到萌化的减益导致的退化，因此并入最高阶是合理的。」
 *
 * ## 口径（与 Web 逐条同义，L1-012）
 * - **链最高阶** = 该 `familyId` 链内「普通形态（非首领）最大 `evolutionStage`」的物种
 *   （与 [PetSpeciesAnalyzer] 的「最高阶」同一条规则）。
 * - 低阶物种的记录（含其全部形态名）并入该最高阶物种名下：计数相加、胜率按
 *   `win / (win + loss)` 重算（与服务端同式）。
 * - **分支链例外（多终不并）**：一条链存在多个并列最高阶物种时（如 family_36 翠顶夫人 /
 *   黑羽夫人），低阶记录无法归属到某一分支 ⇒ 保持原样。
 * - **阈值后置**：服务端 `min_samples` 作用于合并前单名计数 ⇒ 调用方应以 `min_samples = 1`
 *   拉取，再由本合并器按**合并后**总场次过滤（否则被并入的低阶行会被提前丢弃，合并静默偏小）。
 * - **拆分口径（在线 / 助手）不做合并**：仅有率值、无原始计数可加权，率值不可相加 ⇒
 *   合并行置 null，UI 回退展示总对阵次数（宁可少展示，不给错数）。
 *
 * ✅ 符合 L1-003（纯逻辑，无 UI / IO）、L1-016（链级判定唯一实现，勿另写一套）、L2-004（纯函数可单测）
 */
object MatchupWinrateMerger {

    /** 合并用对位条目（与 UI 层 `PetDataDetailViewModel.MatchupEntry` 字段同名同义）。 */
    data class Entry(
        val opponentName: String,
        val winCount: Int,
        val lossCount: Int,
        val totalMatches: Int,
        val winRate: Double,
        /** 在线口径胜率（null = 无样本 / 合并行置空） */
        val onlineWinRate: Double? = null,
        /** 助手（上传）口径胜率（null = 无样本 / 合并行置空） */
        val uploadedWinRate: Double? = null,
        /** ADR-176 修订：玩家口径胜率（仅未合并行保留；合并行置 null + 不足）。 */
        val winRatePlayer: Double? = null,
        val uniqueDecidedUsers: Int = 0,
        val winRateDecided: Int = 0,
        val winRateSufficient: Boolean? = null,
    ) {
        val effectiveWinRate: Double
            get() = winRatePlayer ?: winRate

        val winRateDisplay: String
            get() = if (winRateSufficient == false) "—" else "%.1f%%".format(effectiveWinRate * 100)
    }

    /** 累加桶（合并期可变） */
    private class Acc(var win: Int, var loss: Int, var total: Int, var merged: Boolean)

    /**
     * 构造「原始名 → 链最高阶物种名」索引（键 = 各形态 `petName`）。
     *
     * 仅收录**单终链**（链内并列最高阶物种恰好 1 个）；分支链与无 `familyId` 的登记不参与。
     */
    fun chainFinalNameIndex(forms: List<PetForm>): Map<String, String> {
        val byChain = forms.filter { it.familyId.isNotEmpty() }.groupBy { it.familyId }
        val index = HashMap<String, String>()
        for (members in byChain.values) {
            // 物种键 = pokedexNo（同物种多形态共享）；阶段取普通形态最大值（无普通形态按 1 兜底）
            val bySpecies = members.groupBy { it.pokedexNo }
            val stageOf: (List<PetForm>) -> Int = { species ->
                species.filter { !it.isLeaderForm }.maxOfOrNull { it.evolutionStage } ?: 1
            }
            val maxStage = bySpecies.values.maxOf(stageOf)
            val finalIds = bySpecies.filterValues { stageOf(it) == maxStage }.keys
            if (finalIds.size != 1) continue // 分支链（多终）：不并，避免猜测性归属
            val targetName = PetSpeciesAnalyzer.defaultFormOf(bySpecies[finalIds.first()].orEmpty())
                ?.petName ?: continue
            for ((speciesId, speciesForms) in bySpecies) {
                if (speciesId == finalIds.first()) continue
                for (form in speciesForms) index[form.petName] = targetName
            }
        }
        return index
    }

    /** 查询用名改写：查看低阶物种时改查链最高阶（无链关系 / 分支链 / 已是最高阶 → 原样） */
    fun queryNameFor(index: Map<String, String>, petName: String): String = index[petName] ?: petName

    /**
     * 合并低阶记录 → 按合并后总场次过滤 → 排序（胜率降序 → 场次降序）→ 截断。
     *
     * @param minSamples 合并后总场次下限（对应服务端 `min_samples` 语义）
     * @param limit 展示上限（0 = 不截断）
     */
    fun merge(
        entries: List<Entry>,
        index: Map<String, String>,
        minSamples: Int,
        limit: Int,
    ): List<Entry> {
        val acc = LinkedHashMap<String, Acc>()
        for (e in entries) {
            val name = index[e.opponentName] ?: e.opponentName
            val cur = acc[name]
            if (cur == null) {
                acc[name] = Acc(e.winCount, e.lossCount, e.totalMatches, merged = false)
            } else {
                cur.win += e.winCount
                cur.loss += e.lossCount
                cur.total += e.totalMatches
                cur.merged = true
            }
        }
        val singleByName = entries.associateBy { it.opponentName }

        val merged = acc.map { (name, a) ->
            val single = singleByName[name]
            val denominator = a.win + a.loss
            Entry(
                opponentName = name,
                winCount = a.win,
                lossCount = a.loss,
                totalMatches = a.total,
                // 合并行按计数重算（服务端同式）；未合并行沿用服务端胜率
                winRate = if (a.merged) {
                    if (denominator > 0) a.win.toDouble() / denominator else 0.0
                } else {
                    single?.winRate ?: 0.0
                },
                onlineWinRate = if (a.merged) null else single?.onlineWinRate,
                uploadedWinRate = if (a.merged) null else single?.uploadedWinRate,
                winRatePlayer = if (a.merged) null else single?.winRatePlayer,
                uniqueDecidedUsers = if (a.merged) 0 else single?.uniqueDecidedUsers ?: 0,
                winRateDecided = if (a.merged) a.win + a.loss else single?.winRateDecided ?: (a.win + a.loss),
                winRateSufficient = if (a.merged) false else single?.winRateSufficient,
            )
        }
        val filtered = merged.filter { it.totalMatches >= minSamples }
            .sortedWith(compareByDescending<Entry> { it.effectiveWinRate }.thenByDescending { it.totalMatches })
        return if (limit > 0) filtered.take(limit) else filtered
    }
}
