package com.loyshowdown.core.data.model

/**
 * 每日评价队列阶段机（ADR-462 D3 · 对齐 Web `utils/dailyQuizQueue.ts` 同名同义）。
 *
 * 队列：trait（如有）→ skill[0] → reveal → skill[1] → reveal → done。
 * 口径：
 * - **任一类有题即弹**（撤销 ADR-413「无特性题 → 整窗不出现」）；
 * - 每日 = 1 特性 + 2 技能；旧 3 槽分配日服务端原样下发 N 条，本机按 N 条通用处理；
 * - 逐题提交，中断已答部分保留（服务端 assignment / upsert 天然支持续答）。
 *
 * 纯函数无 IO / 无 Android 依赖，可 JVM 直测（L2-004）。
 */
sealed interface DailyQuizPhase {
    /** 特性题。 */
    data object Trait : DailyQuizPhase

    /** 技能题（[index] = 待答技能题在队列中的下标）。 */
    data class Skill(val index: Int) : DailyQuizPhase

    /** 技能题揭晓面（[index] 同提交题，[result] 服务端响应）。 */
    data class Reveal(val index: Int, val result: SkillFeedbackSubmitResult) : DailyQuizPhase

    /** 收尾（不渲染）。 */
    data object Done : DailyQuizPhase
}

object DailyQuizQueue {

    /**
     * 初始阶段：特性待答 → [DailyQuizPhase.Trait]；否则有技能题 → skill[0]；
     * 两类都无题 → null（整窗不出现）。
     */
    fun initial(traitPending: Boolean, skillCount: Int): DailyQuizPhase? = when {
        traitPending -> DailyQuizPhase.Trait
        skillCount > 0 -> DailyQuizPhase.Skill(0)
        else -> null
    }

    /** 特性提交后：有待答技能 → skill[0]；无 → done（收尾不打扰）。 */
    fun afterTrait(skillCount: Int): DailyQuizPhase =
        if (skillCount > 0) DailyQuizPhase.Skill(0) else DailyQuizPhase.Done

    /** 技能提交成功 → 揭晓面（同 index）。 */
    fun afterSkillSubmit(index: Int, result: SkillFeedbackSubmitResult): DailyQuizPhase =
        DailyQuizPhase.Reveal(index, result)

    /** 揭晓后：还有下一题 → skill[index+1]；否则 → done。 */
    fun afterReveal(index: Int, total: Int): DailyQuizPhase =
        if (index + 1 < total) DailyQuizPhase.Skill(index + 1) else DailyQuizPhase.Done
}
