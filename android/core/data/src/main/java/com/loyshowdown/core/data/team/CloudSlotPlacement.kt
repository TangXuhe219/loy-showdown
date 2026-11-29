package com.loyshowdown.core.data.team

import com.loyshowdown.core.data.model.TeamSlot

/**
 * 云端槽位落位（SavedTeamSpec → 固定 6 槽）**单一实现**。
 *
 * 背景（ADR-278 D1）：`restoreToLocal` 与 `cloudToLocalTeam` 各写过一版还原逻辑，
 * 后者只按 `cloud.pets` 列表下标落位、忽略 `random_slots` ⇒ 进页自动同步把随机槽
 * 冲成空槽、中间空槽还会让其后精灵整体前移。两处必须共用本函数（L1-016）。
 *
 * 规则（与 Web `teamSync.ts teamFromSpec` 同口径）：
 * - 精灵按 `slot_index` 落位；旧 spec 无下标 → 按出现顺序；
 * - 下标已被占用 → 退到第一个空槽（脏 spec 不覆盖已有精灵）；
 * - 随机槽按 `slot_index` 回填，仅填空槽；
 * - 全空（既无精灵也无随机槽）才判空，**全随机队合法**（ADR-278 D2）。
 */
object CloudSlotPlacement {

    /** 固定槽位数（游戏队伍 6 只）。 */
    const val SLOT_COUNT = 6

    /** 一只云端精灵：`slotIndex` 缺省 = 按顺序落位；`slot` 为 null = 本地反查失败。 */
    data class PetEntry(val slotIndex: Int?, val slot: TeamSlot?)

    /** 一个云端随机槽。 */
    data class RandomEntry(val slotIndex: Int, val randomType: String?)

    /**
     * @param slots 恰好 [SLOT_COUNT] 个槽位（未占用的补空槽）
     * @param unresolvedPets 反查失败、未落位的精灵数（供「未匹配槽位」统计）
     */
    data class Result(
        val slots: List<TeamSlot>,
        val placedPets: Int,
        val unresolvedPets: Int,
        val placedRandom: Int,
    ) {
        /** 是否算「有内容」（全随机队为 true）。 */
        val hasContent: Boolean get() = placedPets > 0 || placedRandom > 0
    }

    fun place(pets: List<PetEntry>, randoms: List<RandomEntry>): Result {
        val out = MutableList<TeamSlot?>(SLOT_COUNT) { null }
        var seq = 0
        var placedPets = 0
        var unresolved = 0
        for (entry in pets.take(SLOT_COUNT)) {
            val idx = (entry.slotIndex ?: seq).coerceIn(0, SLOT_COUNT - 1)
            seq++
            val slot = entry.slot
            if (slot == null) {
                unresolved++
                continue
            }
            val target = if (out[idx] == null) idx else out.indexOfFirst { it == null }
            if (target < 0) continue
            out[target] = slot
            placedPets++
        }
        var placedRandom = 0
        for (r in randoms) {
            val idx = r.slotIndex.coerceIn(0, SLOT_COUNT - 1)
            if (out[idx] == null) {
                out[idx] = TeamSlot(slotType = "random", randomType = r.randomType)
                placedRandom++
            }
        }
        return Result(
            slots = out.map { it ?: TeamSlot() },
            placedPets = placedPets,
            unresolvedPets = unresolved,
            placedRandom = placedRandom,
        )
    }
}
