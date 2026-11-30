package com.loyshowdown.spectate.core.harvest

/**
 * 羁绊采集页面推进状态机（ADR-431 D1；纯逻辑，无 Android 依赖，可单测）。
 *
 * 移植自主应用 `RankHarvestService.runHarvest()`（2026-11-20 实机对照定案），口径不变：
 * - 每轮点 6 格（位置 1..6），位置 6 会让窗口上滚一行；
 * - 每轮结束做一次快照（`r<round>`），按「本轮新族系数」判断是否到底；
 * - 到底（fresh == 0）→ 补点 7..11 → `tail` 快照 → 结束 → 再做 `end` 快照；
 * - 单格未回榜先补点一次；连续 3 格最终未回榜 ⇒ 明确失败（不静默跑错）；
 * - 轮次上限 [MAX_ROUNDS] 只做异常兜底。
 *
 * 状态机只负责「下一步点哪里 / 现在该做什么」，手势注入、等待、快照、上传由
 * [RankHarvestRunner] 执行。
 */
class RankHarvestPlan(
    private val coords: HarvestCoords,
    private val maxRounds: Int = MAX_ROUNDS,
) {

    enum class Phase {
        /** 刚启动：先点「全服」页签。 */
        TAB_ALL,

        /** 正在点本轮 6 格。 */
        CELL,

        /** 6 格点完：调用方应做 `r<round>` 快照并回传 fresh。 */
        ROUND_END,

        /** 到底：正在补点 7..11。 */
        TAIL,

        /** 补点完成：调用方应做 `tail` 快照。 */
        TAIL_END,

        /** 正常结束（调用方仍应做 `end` 快照）。 */
        ENDED,

        /** 失败（连续漏点）；[failReason] 说明原因。 */
        FAILED,
    }

    /** 当前要点的格子（retry = 同一格的补点）。 */
    data class Cell(val pos: Int, val x: Int, val y: Int, val retry: Boolean)

    var phase: Phase = Phase.TAB_ALL
        private set

    /** 已完成的轮数（`r<round>` 标签用当前值）。 */
    var round: Int = 0
        private set

    var failReason: String? = null
        private set

    /** 非失败型终止原因（如轮次上限）。 */
    var note: String? = null
        private set

    private var pos = 1
    private var retried = false
    private var missStreak = 0
    private var tailPos = 7

    fun tabAllPoint(): Pair<Int, Int> = coords.tabAll

    fun selectorPoint(): Pair<Int, Int> = coords.selectorIcon

    fun okPoint(): Pair<Int, Int> = coords.ok

    fun currentCell(): Cell? {
        val p = when (phase) {
            Phase.CELL -> pos
            Phase.TAIL -> tailPos
            else -> return null
        }
        val (x, y) = coords.pointOf(p)
        return Cell(p, x, y, retried)
    }

    fun onTabAllDone() {
        check(phase == Phase.TAB_ALL) { "phase=$phase" }
        phase = Phase.CELL
        pos = 1
        retried = false
    }

    /**
     * 上报一次格子点击结果。
     *
     * @return true = 同一格需要补点一次（还没到漏点计数）
     */
    fun onCellResult(got: Boolean): Boolean {
        if (got) {
            retried = false
            missStreak = 0
            advance()
            return false
        }
        if (!retried) {
            retried = true
            return true
        }
        retried = false
        // 到底后的尾部位（7..11）是空族系，本来就不会回榜——只补点、不计漏点、不中止
        //（主应用同口径；2026-11-30 实机：尾部空位把整轮判成 FAILED）。
        if (phase == Phase.CELL) {
            missStreak += 1
            if (missStreak >= MAX_CONSECUTIVE_MISSES) {
                phase = Phase.FAILED
                failReason = "连续 $missStreak 格未收到榜单响应，采集中止"
                return false
            }
        }
        advance()
        return false
    }

    /** 本轮快照后回传「本轮新族系数」，由状态机决定下一步。 */
    fun onRoundSnapshot(fresh: Int) {
        check(phase == Phase.ROUND_END) { "phase=$phase" }
        round += 1
        when {
            fresh == 0 -> {
                phase = Phase.TAIL
                tailPos = 7
                retried = false
            }
            round >= maxRounds -> {
                note = "到达轮次上限 $maxRounds"
                phase = Phase.ENDED
            }
            else -> {
                phase = Phase.CELL
                pos = 1
                retried = false
            }
        }
    }

    /** `tail` 快照完成。 */
    fun onTailSnapshot() {
        check(phase == Phase.TAIL_END) { "phase=$phase" }
        phase = Phase.ENDED
    }

    private fun advance() {
        when (phase) {
            Phase.CELL -> {
                pos += 1
                if (pos > 6) phase = Phase.ROUND_END
            }
            Phase.TAIL -> {
                tailPos += 1
                if (tailPos > 11) phase = Phase.TAIL_END
            }
            else -> error("advance() at phase=$phase")
        }
    }

    companion object {
        const val MAX_ROUNDS = 60
        const val MAX_CONSECUTIVE_MISSES = 3
    }
}
