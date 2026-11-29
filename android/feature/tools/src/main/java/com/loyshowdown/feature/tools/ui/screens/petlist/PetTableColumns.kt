package com.loyshowdown.feature.tools.ui.screens.petlist

import androidx.annotation.StringRes
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.DropdownMenu
import androidx.compose.material3.DropdownMenuItem
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Icon
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import com.loyshowdown.core.data.model.CompositeWeights
import com.loyshowdown.core.data.model.EffectiveStatsCalculator
import com.loyshowdown.core.data.model.EffectiveStatsProfile
import com.loyshowdown.core.data.model.PetDimensionScores
import com.loyshowdown.core.data.model.PetForm
import com.loyshowdown.core.data.model.TraitDimScore
import com.loyshowdown.core.ui.components.PetSpriteImage
import com.loyshowdown.core.ui.components.TypeIcon
import com.loyshowdown.core.ui.theme.LoyThemeColors
import com.loyshowdown.core.ui.theme.Tokens
import com.loyshowdown.feature.tools.R
import com.loyshowdown.feature.tools.viewmodel.PetListViewModel.SortMode

/**
 * 表格列定义（与 Web `COLUMN_DEFS` 同口径；key 同时是偏好持久化标识，勿改名）。
 */
data class PetTableColumn(
    val key: String,
    @StringRes val labelRes: Int,
    val group: PetColumnGroup,
    /** 降序排序档（点表头首次触达）；null = 不可排序 */
    val descSort: SortMode? = null,
    /** 升序排序档 */
    val ascSort: SortMode? = null,
    val numeric: Boolean = false,
    /** 必显列（不可关） */
    val required: Boolean = false,
    /** 小屏自动隐藏（宽度 < 600dp） */
    val hideOnMobile: Boolean = false,
)

/** 全部列（顺序即表格列序）。 */
val PetTableColumns: List<PetTableColumn> = listOf(
    // ── 基础 ──
    PetTableColumn("pokedex", R.string.pet_col_number, PetColumnGroup.Basic, SortMode.PokedexDesc, SortMode.PokedexAsc, numeric = true, hideOnMobile = true),
    PetTableColumn("avatar", R.string.pet_col_avatar, PetColumnGroup.Basic, hideOnMobile = true),
    PetTableColumn("name", R.string.pet_col_name, PetColumnGroup.Basic, SortMode.NameDesc, SortMode.NameAsc, required = true),
    PetTableColumn("types", R.string.pet_col_types, PetColumnGroup.Basic),
    PetTableColumn("trait", R.string.pet_col_trait, PetColumnGroup.Basic, hideOnMobile = true),
    // ── 种族值（默认全开：这是表格的核心用途）──
    PetTableColumn("hp", R.string.pet_col_hp, PetColumnGroup.Stats, SortMode.HpDesc, SortMode.HpAsc, numeric = true),
    PetTableColumn("speed", R.string.pet_col_speed, PetColumnGroup.Stats, SortMode.SpeedDesc, SortMode.SpeedAsc, numeric = true),
    PetTableColumn("attack", R.string.pet_col_attack, PetColumnGroup.Stats, SortMode.AttackDesc, SortMode.AttackAsc, numeric = true),
    PetTableColumn("magicAttack", R.string.pet_col_magic_attack, PetColumnGroup.Stats, SortMode.MagicAttackDesc, SortMode.MagicAttackAsc, numeric = true),
    PetTableColumn("defense", R.string.pet_col_defense, PetColumnGroup.Stats, SortMode.DefenseDesc, SortMode.DefenseAsc, numeric = true),
    PetTableColumn("magicDefense", R.string.pet_col_magic_defense, PetColumnGroup.Stats, SortMode.MagicDefenseDesc, SortMode.MagicDefenseAsc, numeric = true),
    PetTableColumn("statTotal", R.string.pet_col_total, PetColumnGroup.Stats, SortMode.TotalDesc, SortMode.TotalAsc, numeric = true),
    // ── 有效种族值（按特性/加成折算后的口径，默认关）──
    PetTableColumn("effectiveAttack", R.string.pet_col_effective_attack, PetColumnGroup.Effective, SortMode.EffectiveAttackDesc, SortMode.EffectiveAttackAsc, numeric = true),
    PetTableColumn("effectiveMagicAttack", R.string.pet_col_effective_magic_attack, PetColumnGroup.Effective, SortMode.EffectiveMagicAttackDesc, SortMode.EffectiveMagicAttackAsc, numeric = true),
    PetTableColumn("effectiveDefense", R.string.pet_col_effective_defense, PetColumnGroup.Effective, SortMode.EffectiveDefenseDesc, SortMode.EffectiveDefenseAsc, numeric = true),
    PetTableColumn("effectiveMagicDefense", R.string.pet_col_effective_magic_defense, PetColumnGroup.Effective, SortMode.EffectiveMagicDefenseDesc, SortMode.EffectiveMagicDefenseAsc, numeric = true),
    PetTableColumn("effectiveBalance", R.string.pet_col_effective_balance, PetColumnGroup.Effective, SortMode.EffectiveDefaultDesc, SortMode.EffectiveDefaultAsc, numeric = true),
    // ── 评分六维（ADR-111）──
    PetTableColumn("ratingOutput", R.string.pet_col_rating_output, PetColumnGroup.Rating, SortMode.RatingOutputDesc, SortMode.RatingOutputAsc, numeric = true),
    PetTableColumn("ratingDurability", R.string.pet_col_rating_durability, PetColumnGroup.Rating, SortMode.RatingDurabilityDesc, SortMode.RatingDurabilityAsc, numeric = true),
    PetTableColumn("ratingSpeed", R.string.pet_col_rating_speed, PetColumnGroup.Rating, SortMode.RatingSpeedDesc, SortMode.RatingSpeedAsc, numeric = true),
    PetTableColumn("ratingType", R.string.pet_col_rating_type, PetColumnGroup.Rating, SortMode.RatingTypeDesc, SortMode.RatingTypeAsc, numeric = true),
    PetTableColumn("ratingSkill", R.string.pet_col_rating_skill, PetColumnGroup.Rating, SortMode.RatingSkillDesc, SortMode.RatingSkillAsc, numeric = true),
    PetTableColumn("ratingTrait", R.string.pet_col_rating_trait, PetColumnGroup.Rating, SortMode.RatingTraitDesc, SortMode.RatingTraitAsc, numeric = true),
    PetTableColumn("ratingComposite", R.string.pet_col_rating_composite, PetColumnGroup.Rating, SortMode.RatingCompositeDesc, SortMode.RatingCompositeAsc, numeric = true),
)
