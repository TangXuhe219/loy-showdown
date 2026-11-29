package com.loyshowdown.core.data.repository

import com.google.gson.JsonParser

/**
 * ADR-302 D12：settle roster（`0x132c` 12 只）→ 悬浮助手 stats spec 我方名单（纯函数，零 IO）。
 *
 * 背景（黑号修复）：悬浮助手链路的 [com.loyshowdown.feature.battleui.contract.BattleRecordData]
 * 此前不携带任何 spec/名单字段 ⇒ `my_team_spec_json` 整键缺席 ⇒ 服务端 `/analytics/upload`
 * 白名单拒收——**Android 悬浮助手统计从未进入 uploaded 数据集**（157 行全 web_local 的根因）。
 *
 * 口径：
 * - **协议源**（settle roster `name`/`form`，与 `PvpRecordUploader.buildRecord` 同源字段）；
 *   视觉链零参与（L1-020）；
 * - 随机位（`form_conf_id == 20000000` 哨兵）**排除**——随机槽不进 spec `pets`（ADR-302 D1，
 *   随机位走顶层 `random_slots`，即 [PvpRandomSlots.statsSpecSlots]）；
 * - 形态名非空时拼**全标签**「物种名（形态名）」——服务端二段解析（ADR-302 D6）直达精确
 *   form_uid；无形态名回落物种名（服务端物种级展示兜底 D10）；
 * - 只收 `side == "my"` 且名字非空的行，按 `slot` 升序。
 *
 * ✅ 符合 L2-004（纯函数可单测）、L1-019（缺字段如实缺省不猜）、L1-016（判据单点）
 */
object SettleRosterStatsNames {

    /** 随机位哨兵（与 [PvpRandomSlots.RANDOM_CONF_ID] 单点同值；独立常量避免跨对象耦合）。 */
    const val RANDOM_CONF_ID = 20_000_000L

    /**
     * roster JSON 数组原文 → 我方 stats 名单；空输入/无我方行 → 空列表（调用方省略键）。
     * 结构不合法的行逐条跳过（不因单条脏数据丢整局）。
     */
    fun myNames(rosterJson: String?): List<String> {
        if (rosterJson.isNullOrBlank()) return emptyList()
        val rows = runCatching {
            JsonParser.parseString(rosterJson).takeIf { it.isJsonArray }?.asJsonArray
        }.getOrNull() ?: return emptyList()
        val out = ArrayList<Triple<Long, String, String>>() // (slot, name, form)
        for (element in rows) {
            val o = element.takeIf { it.isJsonObject }?.asJsonObject ?: continue
            if (o.strOrNull("side") != "my") continue
            if (o.longOrNull("form_conf_id") == RANDOM_CONF_ID) continue
            val name = o.strOrNull("name")?.trim().orEmpty()
            if (name.isEmpty()) continue
            val slot = o.longOrNull("slot") ?: 0L
            val form = o.strOrNull("form")?.trim().orEmpty()
            out.add(Triple(slot, name, form))
        }
        return out.sortedBy { it.first }.map { (_, name, form) ->
            if (form.isNotEmpty()) "$name（$form）" else name
        }
    }

    private fun com.google.gson.JsonObject.strOrNull(key: String): String? =
        get(key)?.takeIf { !it.isJsonNull && it.isJsonPrimitive && it.asJsonPrimitive.isString }?.asString

    private fun com.google.gson.JsonObject.longOrNull(key: String): Long? =
        get(key)?.takeIf { !it.isJsonNull && it.isJsonPrimitive && it.asJsonPrimitive.isNumber }?.asLong
}
