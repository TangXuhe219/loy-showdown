package com.loyshowdown.core.data.model

/**
 * 卡面小头像槽位条目（2026-11-01 随机槽补齐）。
 *
 * 背景：广场卡片 / 阵容详情的小头像行此前只按 `members[].petName` 渲染，随机位
 * （无 pet_name）被整段丢弃 ⇒ 6 人阵容的卡面只看得到固定位那几只（用户反馈：
 * 随机精灵没有小头像层级的展示）。映射下沉数据层，UI 只负责渲染（L1-003）。
 *
 * - [Member]：固定位精灵，携带 `members` 下标——点击回调按成员寻址，不因随机槽插入而错位；
 *   另带 [Member.formName]（快照 `form_name`，默认形态为空串）：卡面小头像必须按形态解析，
 *   否则变体/首领形态会被画成该名字的默认形态（2026-11-06 用户反馈「广场小头像形态不对」：
 *   卡瓦重·雪山附近的样子 → 草地绿形态、海枝枝·翠绿纶布 → 碧蓝珊瑚）；
 * - [Random]：随机精灵位，只有指定属性（null = 纯随机），UI 渲染「小爪子 + 属性角标」。
 */
sealed interface SharedLineupAvatarSlot {
    data class Member(
        val name: String,
        val memberIndex: Int,
        /** 形态名（默认形态为空串 ⇒ 调用方按名字回落 default 口径）。 */
        val formName: String = "",
    ) : SharedLineupAvatarSlot

    data class Random(val randomType: String?) : SharedLineupAvatarSlot
}

/** 队伍槽位上限（游戏 6 人位）。 */
private const val LINEUP_SLOT_COUNT = 6

/**
 * 阵容快照 → 6 个小头像槽位（按原 `slotIndex` 落位，成员优先、随机槽只落空位）。
 *
 * 口径与 Web `lineupAvatarSlots` / 详情页 `plazaDetailSlots` /
 * `PlazaLineupDetailViewModel.prepareEdit` 一致：
 * - 旧快照缺 `slotIndex` → 按 members 数组顺序落位；越界按 0..5 截断；
 * - 旧数据无 members（2026-10 之前缺解析）→ 退回 `petNames` 顺序；
 * - 空槽位为 null（UI 画淡色爪子占位）。
 *
 * ✅ 符合 L2-004（纯函数，可脱离平台单测）
 */
fun SharedLineup.avatarSlots(): List<SharedLineupAvatarSlot?> {
    val slots = arrayOfNulls<SharedLineupAvatarSlot>(LINEUP_SLOT_COUNT)
    if (members.isNotEmpty()) {
        members.forEachIndexed { memberIndex, member ->
            val idx = (member.slotIndex ?: memberIndex).coerceIn(0, LINEUP_SLOT_COUNT - 1)
            if (slots[idx] == null) {
                slots[idx] = SharedLineupAvatarSlot.Member(
                    name = member.petName,
                    memberIndex = memberIndex,
                    formName = member.formName,
                )
            }
        }
    } else {
        petNames.take(LINEUP_SLOT_COUNT).forEachIndexed { idx, name ->
            // 无 members 的旧快照只剩名字（无形态信息）→ formName 空串，按 default 兜底
            slots[idx] = SharedLineupAvatarSlot.Member(name, idx)
        }
    }
    for (rs in randomSlots) {
        val idx = rs.slotIndex.coerceIn(0, LINEUP_SLOT_COUNT - 1)
        if (slots[idx] == null) slots[idx] = SharedLineupAvatarSlot.Random(rs.randomType)
    }
    return slots.toList()
}
