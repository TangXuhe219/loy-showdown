package com.loyshowdown.feature.tools.ui.components

import androidx.compose.runtime.Composable
import androidx.compose.ui.res.stringResource
import com.loyshowdown.feature.tools.R

/**
 * 技能分类 key → 中文名（i18n 资源映射）。
 *
 * 收敛说明（ADR-072 P2b）：此前 PetDetailScreen（skillCategoryZh）/ SkillListScreen /
 * ToolsHubScreen（categoryZh）各持一份逐字相同实现（违反 L1-016 单一实现 / L2-011），
 * 现收编为模块内单一实现。
 */
@Composable
fun categoryZh(category: String): String = when (category) {
    "physical" -> stringResource(R.string.skill_category_physical)
    "magical" -> stringResource(R.string.skill_category_magical)
    "status" -> stringResource(R.string.skill_category_status)
    "defense" -> stringResource(R.string.skill_category_defense)
    else -> category
}
