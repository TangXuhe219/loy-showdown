package com.loyshowdown.core.data.team

import com.google.gson.JsonArray
import com.google.gson.JsonObject
import com.loyshowdown.core.data.model.BloodlineSemantics
import com.loyshowdown.core.data.model.PetForm
import com.loyshowdown.core.data.model.ResonanceMagics
import com.loyshowdown.core.data.model.Skill
import com.loyshowdown.core.data.model.TeamSlot

/**
 * 广场发布快照构造器（ADR-234 B23 单点下沉）。
 *
 * 背景：此前构造器只存在于 `TeamEditViewModel.buildTeamSnapshotForPublish` 内，
 * 绑定 UI 状态（`_uiState.availablePets`）与技能缓存挂起函数 ⇒ 「发布失败自愈」的
 * M4 自动补发无法复用，只能在协调器里复制第二份（L2-011 禁止）。本对象把**纯构造逻辑**
 * 抽到 core:data，编辑页与 `TeamPublishReconciler` 共用同一实现；行为与抽取前逐字段一致。
 *
 * 快照形状（服务端 `team_snapshot_json`；对齐 Web `buildTeamSnapshotJson` 与 Flutter）：
 * ```json
 * { "team_name": "...", "resonance_magic": "...",
 *   "members": [ { "pet_form_uid", "pet_name", "slot_index", "form_name"?, "types",
 *                  "nature_name", "iv_boosted_stats", "iv_values",
 *                  "skill_uids", "skill_names", "skill_types",
 *                  "bloodline_type"?, "bloodline_element"? } ],
 *   "random_slots": [ { "slot_index", "random_type"? } ]  // 仅当存在随机槽
 * }
 * ```
 *
 * 已知简化（与抽取前完全一致，勿在本批顺手改口径）：
 * - `pet_form_uid` = 本地 `PetForm.id`（广场详情反查同一键）；
 * - `skill_uids` = 本地技能 id 字符串（Android 技能 id 即游戏技能 id）；
 * - `nature_name` = 槽位性格完整名（含加减项）；`iv_boosted_stats` = 6 维中 > 0 的中文名；
 * - 随机槽**不进 members**（无绑定精灵），只进顶层 `random_slots`；
 * - `form_name` 仅变体/首领形态写入（库内 default 形态恒空）。
 *
 * ✅ 符合 L1-003（纯逻辑，无 UI 依赖）、L1-016（单一实现）、L2-004（可单测）
 */
object TeamSnapshotBuilder {

    /**
     * 构造发布快照。
     *
     * @param teamName 队伍名（同时作为发布标题的默认来源）
     * @param resonanceMagicItemId 共鸣魔法 item_id（null = 未携带，不写字段）
     * @param slots 6 槽位（`TeamSlot`，含随机槽与个体值）
     * @param availablePets 图鉴全量（槽位 `petFormId` → `PetForm` 反查）
     * @param skillsFor 形态学习面查询（调用方自带缓存；返回集合内部按 id 去重）
     */
    suspend fun build(
        teamName: String,
        resonanceMagicItemId: Int?,
        slots: List<TeamSlot>,
        availablePets: List<PetForm>,
        skillsFor: suspend (formUid: String) -> List<Skill>,
    ): JsonObject {
        val members = JsonArray()
        val randomSlots = JsonArray()
        val petsById = availablePets.associateBy { it.id }

        for ((slotIndex, slot) in slots.withIndex()) {
            // 随机槽：写顶层 random_slots，members 保持只含具体精灵
            // （服务端 parse_snapshot_pets 按 pet_name 建索引，空名会跳过，不会造假日精灵）。
            if (slot.slotType == "random") {
                randomSlots.add(
                    JsonObject().apply {
                        addProperty("slot_index", slotIndex)
                        if (!slot.randomType.isNullOrBlank()) addProperty("random_type", slot.randomType)
                    },
                )
                continue
            }
            val uid = slot.petFormId ?: continue
            val pet = petsById[uid] ?: continue
            val selected = skillsFor(uid).distinctBy { it.id }.filter { it.id in slot.skills }

            members.add(
                JsonObject().apply {
                    addProperty("pet_form_uid", pet.id)
                    addProperty("pet_name", pet.petName)
                    addProperty("slot_index", slotIndex)
                    // form_name 仅变体/首领形态写入（库内 default 形态 form_name 恒空）。
                    // 缺此键会让导入方丢失形态信息（回退默认形态）。
                    if (pet.formName.isNotEmpty()) addProperty("form_name", pet.formName)
                    add("types", JsonArray().apply {
                        add(pet.primaryType)
                        pet.secondaryType?.let { add(it) }
                    })
                    addProperty("nature_name", slot.nature ?: "")
                    // 个体值加点：6 项 > 0 的属性中文名（对齐 Flutter ivBoostedStats 约定）。
                    add("iv_boosted_stats", JsonArray().apply {
                        if (slot.ivHp > 0) add("生命")
                        if (slot.ivAttack > 0) add("物攻")
                        if (slot.ivMagicAttack > 0) add("魔攻")
                        if (slot.ivDefense > 0) add("物防")
                        if (slot.ivMagicDefense > 0) add("魔防")
                        if (slot.ivSpeed > 0) add("速度")
                    })
                    // 个体值数值（0-60 内部值；供 match-pet-config 逐值精确聚合，
                    // 兼容旧数据时服务端按 iv_boosted_stats 推导 60/0）。
                    add("iv_values", JsonObject().apply {
                        addProperty("hp", slot.ivHp)
                        addProperty("attack", slot.ivAttack)
                        addProperty("magic_attack", slot.ivMagicAttack)
                        addProperty("defense", slot.ivDefense)
                        addProperty("magic_defense", slot.ivMagicDefense)
                        addProperty("speed", slot.ivSpeed)
                    })
                    add("skill_uids", JsonArray().apply { selected.forEach { add(it.id.toString()) } })
                    add("skill_names", JsonArray().apply { selected.forEach { add(it.name) } })
                    add("skill_types", JsonArray().apply { selected.forEach { add(it.type) } })
                    // 血脉（首领/属性）。游戏不存在「无血脉」：槽位未设置 → 按形态首个系别写
                    // (type, primaryType)，与游戏默认一致（2026-11-20 用户口径）。
                    (bloodlineSnapshotOf(slot.bloodline)
                        ?: bloodlineSnapshotOf(BloodlineSemantics.nameOfElement(pet.primaryType)))?.let { (type, element) ->
                        addProperty("bloodline_type", type)
                        element?.let { addProperty("bloodline_element", it) }
                    }
                },
            )
        }

        return JsonObject().apply {
            addProperty("team_name", teamName)
            ResonanceMagics.byItemId(resonanceMagicItemId)?.name?.let { addProperty("resonance_magic", it) }
            add("members", members)
            if (randomSlots.size() > 0) add("random_slots", randomSlots)
        }
    }

    /**
     * 血脉中文名 → 快照字段 `(bloodline_type, bloodline_element)`。
     *
     * - 首领血脉 → `("leader", null)`（无元素字段）
     * - 属性血脉（如「草系血脉」）→ `("type", "grass")`（元素英文枚举名）
     * - 空/未识别 → null（不写字段，不猜）
     *
     * 2026-11-08 收敛（ADR-317）：表数据与解析全部委托 [BloodlineSemantics]（→ Rust
     * `BLOOD_TABLE` / `parse_bloodline_id`），本函数不再持有血脉字面量表——原副本停在
     * 18 号血脉，20~24（巨兽/黑魔法/异核/污染/奇异）解析成 null。
     */
    fun bloodlineSnapshotOf(bloodline: String?): Pair<String, String?>? {
        val (type, element) = BloodlineSemantics.resolve(bloodline)
        return type?.let { it to element }
    }
}
