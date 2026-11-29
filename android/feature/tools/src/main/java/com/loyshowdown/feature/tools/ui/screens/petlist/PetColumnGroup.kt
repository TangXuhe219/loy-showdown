package com.loyshowdown.feature.tools.ui.screens.petlist

import androidx.annotation.StringRes
import com.loyshowdown.feature.tools.R

/** 表格列的展示分组（与 Web 列选择器同一套口径）。 */
enum class PetColumnGroup(@StringRes val labelRes: Int) {
    Basic(R.string.pet_col_group_basic),
    Stats(R.string.pet_col_group_stats),
    Effective(R.string.pet_col_group_effective),
    Rating(R.string.pet_col_group_rating),
    Other(R.string.pet_col_group_other),
}
