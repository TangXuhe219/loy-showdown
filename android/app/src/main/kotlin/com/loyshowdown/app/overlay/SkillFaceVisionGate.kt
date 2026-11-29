package com.loyshowdown.app.overlay

/**
 * 技能面「视觉佐证选源」纯函数（B27 / ADR-253 D6 剩余项；桌面 `assistantAutoPoller.ts:4028-4063` 同口径）。
 *
 * 场景：协议携带面在同一宠上出现**两组不同 4 技交替**（换宠瞬态 / 动态栏滞后）。
 * 旧实现只有「连续两次一致」一道闸，两组交替时错组只要连出两拍就会被放进来；
 * 而「战斗界面技能栏 OCR」此刻读到的恰恰是场上这只的真实面——拿它当裁判：
 *
 * - 候选与 OCR 重叠 **严格大于** 已接受面 ⇒ [Verdict.ACCEPT]（一拍收敛，不被先到的错组锁死）；
 * - 候选重叠 **严格小于** 已接受面 ⇒ [Verdict.VETO]（直接否决，不是「等二次确认」）；
 * - 相等 / 无 OCR 名 ⇒ [Verdict.NONE]（回落抖动抑制）。
 *
 * 只做集合比较，不查库、不持状态（L2-004 可单测）；名字匹配函数由调用方注入
 * （与 `sameSkillName` 同源，禁止这里再写一份模糊匹配）。
 */
internal object SkillFaceVisionGate {
    enum class Verdict { ACCEPT, VETO, NONE }

    fun judge(
        candidateNames: List<String>,
        acceptedNames: List<String>,
        visionNames: List<String>,
        matches: (String, String) -> Boolean,
    ): Verdict {
        if (visionNames.isEmpty()) return Verdict.NONE
        fun overlap(names: List<String>): Int =
            names.count { n -> visionNames.any { v -> matches(n, v) } }
        val candidate = overlap(candidateNames)
        val accepted = overlap(acceptedNames)
        return when {
            candidate > accepted -> Verdict.ACCEPT
            candidate < accepted -> Verdict.VETO
            else -> Verdict.NONE
        }
    }
}
