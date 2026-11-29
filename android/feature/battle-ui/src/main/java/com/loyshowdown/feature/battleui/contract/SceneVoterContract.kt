package com.loyshowdown.feature.battleui.contract

/**
 * 场景多帧一致性投票器契约（ADR-007：实现保留在 app 壳，battle-ui 仅依赖契约）。
 *
 * 对 sceneType 滑动窗口多数投票，只有「改变的稳定场景」才驱动状态机，
 * 抑制单帧 OCR 抖动导致的悬浮窗乱跳/误记。
 */
interface SceneVoterContract<T> {

    /**
     * 记录一次观察并返回多数投票结果。
     *
     * @return 连续多数一致的新场景值；未达阈值/无变化时返回 null。
     */
    fun record(value: T): T?

    /**
     * 当前稳定场景值（最近一次对外输出的值；实时性 v2，2026-08-28）。
     *
     * 供「场景内刷新」路径使用：哨兵判定画面有变化但场景标签未变时，
     * 以此值作为 sceneOverride 驱动精细识别（回合中段横幅/HP 事件捕获）。
     */
    val currentStable: T?

    /** 重置投票窗口。 */
    fun reset()
}
