package com.loyshowdown.app.service

import com.loyshowdown.feature.battleui.contract.SceneVoterContract
import javax.inject.Inject

/**
 * 多帧一致性投票器（自动记录，2026-08-23）。
 *
 * 背景：单帧 OCR / 场景识别存在抖动——一次误判会瞬间改变 sceneType，
 * 自动记录若每帧都驱动状态机，悬浮窗会乱跳、对局数据会被误记。
 *
 * 算法（滑动窗口多数投票）：
 * - 保留最近 [windowSize] 帧的识别值（FIFO）；
 * - 取出现次数最多的值作为候选；当候选出现次数 ≥ [threshold]，
 *   且严格高于次高值（避免平票）时判定为稳定；
 * - 仅在稳定候选【发生改变】时向外输出一次（[record] 返回非 null），
 *   避免同一稳定场景每帧重复触发状态机。
 *
 * 应用：对 [FloatingBattleSession.onSceneDetected] 的 sceneType 做投票，
 * 只有「改变的稳定场景」才驱动状态机流转。
 *
 * 窗口参数（当前为构造内固定默认值）：[windowSize] 滑动窗口帧数（越大越稳、
 * 对真实切换反应越慢）；[threshold] 判定稳定所需的最少票数（须 ≤ windowSize）。
 *
 * ✅ 符合 L1-003（纯逻辑无 UI）、L2-004（可单测）、L2-011（复用统一投票器）
 */
class SceneVoter<T> @Inject constructor() : SceneVoterContract<T> {

    /** 滑动窗口帧数（越大越稳、对真实切换反应越慢）。 */
    private val windowSize: Int = 5

    /** 判定稳定所需的最少票数（须 ≤ windowSize）。 */
    private val threshold: Int = 3

    /** 最近 [windowSize] 帧的识别值（FIFO）。 */
    private val window = ArrayDeque<T>()

    /** 上一次对外输出的稳定值（用于检测「变化时才输出」）。 */
    private var lastEmitted: T? = null

    /** 当前稳定场景值（实时性 v2：场景内刷新路径的 sceneOverride 来源）。 */
    override val currentStable: T?
        get() = lastEmitted

    /**
     * 记录一帧识别值。
     *
     * 若该帧使某个值达成稳定多数，且该稳定值不同于上次输出，
     * 返回该稳定值（即一次「场景切换」事件）；否则返回 null。
     */
    override fun record(value: T): T? {
        window.addLast(value)
        while (window.size > windowSize) window.removeFirst()

        val counts = window.groupingBy { it }.eachCount()
        val top = counts.maxByOrNull { it.value } ?: return null
        val second = counts.filterKeys { it != top.key }.maxByOrNull { it.value }

        val isStable = top.value >= threshold &&
            (second == null || top.value > second.value)
        if (isStable && top.key != lastEmitted) {
            lastEmitted = top.key
            return top.key
        }
        return null
    }

    /** 清空投票窗口（新对局开始 / 手动复位）。 */
    override fun reset() {
        window.clear()
        lastEmitted = null
    }
}
