package com.loyshowdown.core.data.model

/**
 * 形态级自愈评分裁决（2026-10-14，与 Web `refineFormBySkillCoverage` 同构同义）。
 *
 * 背景：阵容码备注 / 精灵名只到**物种**粒度——同名多形态（乌拉塔「极昼的样子」/
 * 「极夜的样子」的 petName 都是「乌拉塔」）无法靠名字区分；技能池是**形态级**硬证据
 * （如滚雪球 7090270 仅极夜可学）。映射表被污染 / 按名兜底取到任意形态时，用解码
 * 技能做二次裁决（用户报告 2026-10-14：导入显示成极昼，码内实为极夜 3541）。
 *
 * 保守裁决规则（防来回摆动、防数据缺漏时乱切，L1-019）：
 * 1. 候选 ≤1 个 → 不动；
 * 2. 只统计「至少一个候选技能池里出现过」的解码技能（本地池缺漏的技能不参与打分；
 *    0 = 空槽哨兵、随机技能哨兵一律剔除）；
 * 3. 仅当存在**唯一最优**且**严格**优于当前形态时才切换；平局 / 无证据 / 当前已最优
 *    → 维持当前形态。
 */
object FormSkillCoverage {
    /**
     * @param candidateIds 候选形态稳定 id（与 [pools] 同序）
     * @param pools 各候选形态的技能池（game_skill_id 集合；Rust schema `skills.id` 即 game_skill_id）
     * @param decodedSkillGids 阵容码解码出的技能 game_skill_id 列表（含 0 / 哨兵，函数内过滤）
     * @param currentIdx 当前解析到的形态在候选中的下标（越界按「无当前」处理，只认唯一最优）
     * @param randomSkillGid 随机技能哨兵（测试可传 null 跳过；生产传 [RANDOM_SKILL_GAME_ID]）
     * @return 应采用的候选下标（维持现状时返回 [currentIdx]）
     */
    fun pick(
        candidateIds: List<String>,
        pools: List<Set<Int>>,
        decodedSkillGids: List<Int>,
        currentIdx: Int,
        randomSkillGid: Int? = null,
    ): Int {
        require(candidateIds.size == pools.size) { "候选与技能池数量不一致" }
        if (candidateIds.size <= 1) return currentIdx
        val gids = decodedSkillGids.filter { it != 0 && (randomSkillGid == null || it != randomSkillGid) }
        if (gids.isEmpty()) return currentIdx
        val relevant = gids.filter { g -> pools.any { g in it } }
        if (relevant.isEmpty()) return currentIdx
        val scores = pools.map { p -> relevant.count { it in p } }
        val currentScore = scores.getOrNull(currentIdx) ?: -1
        val best = scores.max()
        val bestCount = scores.count { it == best }
        if (best <= currentScore || bestCount != 1) return currentIdx
        return scores.indexOf(best)
    }
}
