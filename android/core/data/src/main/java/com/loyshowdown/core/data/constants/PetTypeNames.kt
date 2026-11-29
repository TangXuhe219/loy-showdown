package com.loyshowdown.core.data.constants

/**
 * 属性英文键 → 中文名（数据层单一真相源，ADR-430 · 2026-11-29）。
 *
 * # 为什么放在数据层
 * 种子库 `types.json` 的 name_zh 是属性中文名的真相源，但运行时 `PetForm.primaryType`
 * 是英文键（water/grass…）。此前有三处各自的英文→中文映射副本（`core/ui Tokens.Type.zhNames`、
 * `DamageCalcViewModel.TYPE_ZH_PREFIX` 等），搜索层则完全没有中文属性名映射，导致
 * 「水」这类属性查询在工具页零命中。本对象收敛为唯一映射，UI 与搜索都从这里取（L1-016 / L2-011）。
 *
 * # 口径
 * - [ZH]：英文键 → 中文名（与种子库 types.name_zh 一致，18 系）；
 * - [searchAliases]：搜索用别名 = 中文名 + 口语「X系」（特性/技能描述里说「水系技能」）。
 *
 * ✅ 符合 L1-001（数据层，无 UI 依赖）、L1-016（单一实现）、L2-004（纯数据可单测）
 */
object PetTypeNames {

    /** 英文属性键 → 中文名（权威映射；未知键返回 null，由调用方决定兜底文案） */
    val ZH: Map<String, String> = mapOf(
        "normal" to "普通", "grass" to "草", "fire" to "火", "water" to "水",
        "light" to "光", "ground" to "地", "ice" to "冰", "dragon" to "龙",
        "electric" to "电", "poison" to "毒", "bug" to "虫", "fighting" to "武",
        "flying" to "翼", "cute" to "萌", "ghost" to "幽", "dark" to "恶",
        "machine" to "机械", "phantom" to "幻",
    )

    /** 属性英文键 → 中文名（大小写不敏感；未知/空返回 null） */
    fun zhName(type: String?): String? {
        if (type.isNullOrBlank()) return null
        return ZH[type.trim().lowercase()]
    }

    /**
     * 搜索别名（属性字段匹配用）：中文名 + 「X系」口语。
     * 中文名缺失时返回空列表（该属性只有英文键可搜，保持原行为）。
     */
    fun searchAliases(type: String?): List<String> {
        val zh = zhName(type) ?: return emptyList()
        return listOf(zh, "${zh}系")
    }
}
