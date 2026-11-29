package com.loyshowdown.feature.tools.viewmodel

import androidx.annotation.StringRes
import com.loyshowdown.feature.tools.R

/** 精灵图鉴呈现方式（三档，与 Web `PetListViewMode` 对齐）。 */
enum class PetViewMode(@StringRes val labelRes: Int) {
    /** 立绘卡片网格（视觉优先，认脸） */
    Card(R.string.pet_view_mode_card),

    /** 横向卡网格（小头像 + 名称/形态/属性，一屏卡数约为卡片档的 2~3 倍） */
    Compact(R.string.pet_view_mode_compact),

    /** 表格（二维：纵向精灵 × 横向数值，可自选列、点表头排序、名称列冻结） */
    Table(R.string.pet_view_mode_table),
}

