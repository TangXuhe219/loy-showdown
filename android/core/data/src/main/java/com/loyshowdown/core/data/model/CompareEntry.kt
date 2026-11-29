package com.loyshowdown.core.data.model

/**
 * 精灵对比条目 — 封装精灵与其形态的引用。
 *
 * 对齐 Flutter lib/models/compare_entry.dart。
 * 对比的基本单位是形态（[PetForm]），因为种族值/技能池/特性都是形态级数据。
 *
 * 设计决策（2026-07-27）：
 * - 对比粒度为形态级，同精灵不同形态（如异色突变）作为独立条目
 * - 不限对比数量，对比页面横向滚动展示
 * - 身高/体重取 Pet 级别数据（从主默认形态读取的代表值）
 * - 种族值/系别/特性/技能池取 PetForm 级别数据
 *
 * 移植说明：Flutter 端持有 `Pet` 对象（name / pokedexNo / heightMin-Max / weightMin-Max），
 * Android 端无 Pet 类，以 [petName] + [pokedexNo] 字符串/整型替代（身高体重在 [PetForm] 上已有）。
 *
 * 不可变值对象，按 [uid] 判等（同一形态不可重复添加）。
 *
 * @param petName 精灵物种名称（展示用）
 * @param pokedexNo 图鉴编号
 * @param form 精灵形态引用（提供 baseStats / types / trait / skillPool / formName）
 */
data class CompareEntry(
    val petName: String,
    val pokedexNo: Int,
    val form: PetForm,
) {
    /**
     * 唯一标识（formUid），用于去重和移除。
     *
     * 对齐 Flutter `form.formUid`；Android [PetForm.id] 即种子库 form_uid。
     */
    val uid: String
        get() = form.id

    /**
     * 显示名称：精灵名 + 形态名（如有）。
     *
     * 示例：
     * - 默认形态 → "壳栗丝鼠"
     * - 变体形态 → "壳栗丝鼠（异色突变）"
     */
    val displayName: String
        get() = if (form.formName.isNotEmpty()) {
            "$petName（${form.formName}）"
        } else {
            petName
        }

    /** 按 uid 判等（同一形态不可重复添加）。 */
    override fun equals(other: Any?): Boolean =
        this === other || (other is CompareEntry && uid == other.uid)

    override fun hashCode(): Int = uid.hashCode()

    override fun toString(): String = "CompareEntry($displayName)"
}
