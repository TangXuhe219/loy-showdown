package com.loyshowdown.core.data.repository

import com.google.gson.JsonArray
import com.google.gson.JsonNull
import com.google.gson.JsonObject
import com.google.gson.JsonParser

/**
 * `0x1316` 逐槽元数据 → 上报契约 `randomSlots`（ADR-233 / ADR-293）——纯函数，零 IO。
 *
 * 输入 = Rust `protocol_settle_json()` 每条记录的 `init_slots`（`battle_init_slots::slots_json`）：
 * `{my:[{slot,petId,confId,baseConfId,name,petType,unitType}], enemy:[…]}`。
 *
 * 输出 = 服务端契约 `randomSlots.{my|enemy}[].{slot, unitType}`（与桌面
 * `assistantAutoPoller.fetchRandomSlots` 同形同义）：
 * - 随机位判据 = `petType == 3`（第一判据）或 `confId == 20000000`（第二判据，结算帧兜底）；
 * - `unitType` = 随机位配置属性（3 草 / 4 火 / 5 水 … 20 幻）；缺席写 **null**（不猜）；
 * - 槽序只收 0..5；一律按 slot 升序。
 *
 * 为什么必须上传：`0x132c` 结算名单没有 `pet_type`，服务端只能从 `formConfId` 判「是随机位」，
 * **属性只能来自本帧**；缺了它，阵容骨架键恒为 `?`（ADR-233 既有缺口）。
 *
 * ✅ 符合 L1-019（缺字段不猜）、L2-004（纯函数可单测）、L1-016（判据单点）
 */
object PvpRandomSlots {

    /** 随机位哨兵（`0x1316` `BattleInsidePetInfo.conf_id` / `PetData.conf_id`）。 */
    const val RANDOM_CONF_ID = 20_000_000L

    /** `PetTypeInfo.ENUM.PET_TYPE_RANDOM`。 */
    const val PET_TYPE_RANDOM = 3

    /**
     * `init_slots` → `randomSlots`；无随机位/无输入 → null（键省略，不上报空对象）。
     *
     * 结构不合法的条目逐条跳过（不因单条脏数据丢整局）。
     */
    fun build(initSlots: JsonObject?): JsonObject? {
        if (initSlots == null) return null
        val my = side(initSlots, "my")
        val enemy = side(initSlots, "enemy")
        if (my == null && enemy == null) return null
        return JsonObject().apply {
            my?.let { add("my", it) }
            enemy?.let { add("enemy", it) }
        }
    }

    private fun side(root: JsonObject, name: String): JsonArray? {
        val rows = root.get(name)?.takeIf { it.isJsonArray }?.asJsonArray ?: return null
        val out = ArrayList<Pair<Int, Int?>>()
        for (element in rows) {
            val o = element.takeIf { it.isJsonObject }?.asJsonObject ?: continue
            val slot = o.intOrNull("slot") ?: continue
            if (slot !in 0..5) continue
            val petType = o.intOrNull("petType")
            val confId = o.longOrNull("confId")
            val random = petType == PET_TYPE_RANDOM || confId == RANDOM_CONF_ID
            if (!random) continue
            // unitType 缺席 = 属性未知 ⇒ 显式 null（服务端骨架键写 `?`，不猜）
            out.add(slot to o.intOrNull("unitType"))
        }
        if (out.isEmpty()) return null
        return JsonArray().apply {
            out.sortedBy { it.first }.forEach { (slot, unit) ->
                add(
                    JsonObject().apply {
                        addProperty("slot", slot)
                        if (unit != null) addProperty("unitType", unit) else add("unitType", JsonNull.INSTANCE)
                    },
                )
            }
        }
    }

    /**
     * ADR-302 D1/D8：`init_slots` 我方随机位 → stats spec 顶层 `random_slots` 契约
     * （`[{"slot_index", "unit_type"(, "name")}]`；**协议源**——视觉 `RandomSlotRecord`
     * 零权级（L1-020），禁止进入统计链）。
     *
     * 判据与 [side] 单点同源（`petType==3` / `confId==20000000`）；`name` = 0x1316 `name`
     * （协议名单名，仅审计不进键）；`unit_type` 缺席写 **JsonNull**（服务端骨架键 `?`，不猜）。
     * 无随机位/无输入 → null（键省略）。
     *
     * ✅ 符合 L2-004（纯函数可单测）、L1-016（判据单点）
     */
    /** ADR-302 D8：org.json 便捷重载（VPN 服务结算拍消费；转换失败 = null 不猜）。 */
    fun statsSpecSlots(initSlots: org.json.JSONObject?): JsonArray? {
        val gson = initSlots?.let { o ->
            runCatching {
                JsonParser.parseString(o.toString()).takeIf { it.isJsonObject }?.asJsonObject
            }.getOrNull()
        } ?: return null
        return statsSpecSlots(gson)
    }

    fun statsSpecSlots(initSlots: JsonObject?): JsonArray? {
        if (initSlots == null) return null
        val rows = initSlots.get("my")?.takeIf { it.isJsonArray }?.asJsonArray ?: return null
        val out = ArrayList<Triple<Int, Int?, String?>>()
        for (element in rows) {
            val o = element.takeIf { it.isJsonObject }?.asJsonObject ?: continue
            val slot = o.intOrNull("slot") ?: continue
            if (slot !in 0..5) continue
            val petType = o.intOrNull("petType")
            val confId = o.longOrNull("confId")
            if (petType != PET_TYPE_RANDOM && confId != RANDOM_CONF_ID) continue
            out.add(Triple(slot, o.intOrNull("unitType"), o.strOrNull("name")))
        }
        if (out.isEmpty()) return null
        return JsonArray().apply {
            out.sortedBy { it.first }.forEach { (slot, unit, name) ->
                add(
                    JsonObject().apply {
                        addProperty("slot_index", slot)
                        if (unit != null) addProperty("unit_type", unit) else add("unit_type", JsonNull.INSTANCE)
                        if (!name.isNullOrBlank()) addProperty("name", name)
                    },
                )
            }
        }
    }

    private fun JsonObject.intOrNull(key: String): Int? =
        get(key)?.takeIf { !it.isJsonNull && it.isJsonPrimitive && it.asJsonPrimitive.isNumber }?.asInt

    private fun JsonObject.strOrNull(key: String): String? =
        get(key)?.takeIf { !it.isJsonNull && it.isJsonPrimitive && it.asJsonPrimitive.isString }?.asString

    private fun JsonObject.longOrNull(key: String): Long? =
        get(key)?.takeIf { !it.isJsonNull && it.isJsonPrimitive && it.asJsonPrimitive.isNumber }?.asLong
}
