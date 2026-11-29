package com.loyshowdown.feature.tools.viewmodel

import androidx.annotation.StringRes
import com.loyshowdown.feature.tools.R

/**
 * 技能图鉴呈现方式（两档，与 Web `SkillViewMode` 对齐）。
 *
 * 2026-11-05 收敛：纯图标档（离开名称无法识别）与紧凑行档（与详细行差别过小）已砍掉。
 */
enum class SkillViewMode(@StringRes val labelRes: Int) {
    /** 图标卡网格：图标 + 名称 + 属性 + 能耗/威力（扫视定位） */
    IconLabel(R.string.skill_view_icon_label),

    /** 详细列表：图标 + 名称 + 分类 + 能耗/威力 + 描述 + 双行评分（判读） */
    Detail(R.string.skill_view_detail),
}
