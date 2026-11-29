package com.loyshowdown.app.overlay

/**
 * 悬浮面板共享数值格式化（2026-11-14）。
 *
 * 为什么单独抽出来：A 面板与 B 推断页的威胁条都要显示「受击百分比」，
 * 但 `AdvisorPage` 里已有一个**语义不同**的私有 `formatPct`（先 ×100 再补 `%`，
 * 用于 0~1 概率）。同名改可见性会直接编译冲突，所以这里用独立名字承载
 * 「已经是百分数」的口径，A/B 共用一份，避免再复制第三份。
 */
internal fun formatPercentValue(v: Double): String =
    if (v % 1.0 == 0.0) v.toInt().toString() else v.toString()
