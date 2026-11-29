package com.loyshowdown.core.data.model

// ═════════════════════════════════════════════════════════════════════
//  共鸣魔法（Resonance Magic）
//
//  背景（2026-08-20）：队伍编辑页「共鸣魔法」原为 [TODO] 占位，对齐
//  Flutter team_edit_page（共鸣魔法选择）补齐 UI 功能。
//
//  数据（2026-08-25 P0 数据源闭环）：seed_rust.db resonance_magics 表全量
//  7 条（含未上线），经 Rust FFI `queryResonanceMagics()` 拉取；[ResonanceMagics]
//  常量仅作 mock 兜底（FFI/.so 缺失时保证 App 可用）。
//
//  字段说明（对齐 Rust ResonanceMagicRow / Flutter resonance_magics 表）：
//  - itemId：道具 ID（BAG_ITEM_CONF.id，104001~104007），阵容码 magicId 引用
//  - playerMagicId：玩家魔法 ID（100001~100007）；skillId：技能 ID（7010010~）
//  - isReleased：是否已上线（UI 仅展示已上线，新魔法上线无需改代码）
//  - sortOrder：排序序号；targetBloodLimit：血脉限制 JSON（null=不限制）
//  - iconLocalPath：图标相对路径；notes：备注（如遁逃术 PVP 不生效）
//  - 3 色约束：无颜色字段，UI 统一主色表达
// ═════════════════════════════════════════════════════════════════════

/**
 * 共鸣魔法数据类。
 */
data class ResonanceMagic(
    val itemId: Int,
    val name: String,
    val description: String,
    val maxUses: Int = 1,
    val cooldown: Int = 0,
    val sortOrder: Int = 0,
    val playerMagicId: Int? = null,
    val skillId: Int? = null,
    val isReleased: Boolean = false,
    val targetBloodLimit: String? = null,
    val iconLocalPath: String? = null,
    val notes: String? = null,
) {
    companion object {
        /**
         * 从 UniFFI ResonanceMagicRow 转换为应用模型（P0 数据源闭环）。
         */
        fun fromResonanceMagicRow(row: uniffi.loy_showdown_ffi.ResonanceMagicRow): ResonanceMagic =
            ResonanceMagic(
                itemId = row.itemId.toInt(),
                name = row.name,
                description = row.description,
                maxUses = row.maxUses,
                cooldown = row.cooldown,
                sortOrder = row.sortOrder,
                playerMagicId = row.playerMagicId?.toInt(),
                skillId = row.skillId?.toInt(),
                isReleased = row.isReleased,
                targetBloodLimit = row.targetBloodLimit,
                iconLocalPath = row.iconLocalPath,
                notes = row.notes,
            )
    }
}

/**
 * 共鸣魔法 mock 兜底清单（对齐 Flutter allResonanceMagics，按 sortOrder 排序）。
 *
 * 仅当 Rust FFI 拉取失败（.so 缺失/库损坏）时使用；正常路径走
 * PetRepository.resonanceMagics()（seed_rust.db 全量 7 条 + is_released 过滤）。
 */
object ResonanceMagics {

    /** 进化之力（sortOrder=301001）：对首领血脉精灵使用，本场进化首领形态。 */
    val EvolutionPower = ResonanceMagic(
        itemId = 104007,
        name = "进化之力",
        description = "对首领血脉的精灵使用，可以使该精灵在本场战斗中进化为首领形态",
        maxUses = 1,
        cooldown = 0,
        sortOrder = 301001,
        isReleased = true,
    )

    /** 光合治愈（sortOrder=301002）：对任意血脉精灵使用，恢复 50% 生命。 */
    val PhotosynthesisHeal = ResonanceMagic(
        itemId = 104001,
        name = "光合治愈",
        description = "对任意血脉精灵使用，恢复精灵50%生命。",
        maxUses = 1,
        cooldown = 0,
        sortOrder = 301002,
        isReleased = true,
    )

    /** 愿力强化（sortOrder=301003）：本回合首个技能替换为【愿力冲击】。 */
    val WillpowerEnhance = ResonanceMagic(
        itemId = 104002,
        name = "愿力强化",
        description = "对任意系别血脉的精灵使用，本回合技能栏首个技能替换为【愿力冲击】",
        maxUses = 2,
        cooldown = 3,
        sortOrder = 301003,
        isReleased = true,
    )

    /** 全部已上线魔法（按 sortOrder 升序）。 */
    val ALL: List<ResonanceMagic> = listOf(
        EvolutionPower,
        PhotosynthesisHeal,
        WillpowerEnhance,
    )

    /** 按 itemId 查找（未找到返回 null）。 */
    fun byItemId(itemId: Int?): ResonanceMagic? =
        itemId?.let { id -> ALL.firstOrNull { it.itemId == id } }

    /**
     * ADR-405 D6：按**协议 skill_id** 查找（`0x132c f35` / `0x1324 et=50` 给出的 id 空间）。
     *
     * 映射关系（`resonance_magics.json` 实测）：skill_id 7010010..7010070 ↔ itemId 104001..104007
     * （线性：`itemId = 104000 + (skillId-7010000)/10`）。表外/非该段 ⇒ null（不猜）。
     * 返回 null 也可能是「已下线魔法不在 [ALL]」——调用方如实缺省（L1-019）。
     */
    fun bySkillId(skillId: Int?): ResonanceMagic? {
        val sid = skillId?.takeIf { it > 0 } ?: return null
        if (sid < 7_010_010 || sid > 7_010_999) return null
        val offset = sid - 7_010_000
        if (offset % 10 != 0) return null
        return byItemId(104_000 + offset / 10)
    }
}
