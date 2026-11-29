package com.loyshowdown.app.overlay

import com.google.gson.JsonObject
import com.google.gson.JsonParser

/**
 * E4（ADR-206 D4 · B5 前置）：敌方动作价值表（**双列同视角**）。
 *
 * 引擎侧 `BattleAdvisor::analyze_enemy_actions` 用支付矩阵派生：`values[i][j]` 按定义
 * 就是我方胜率，所以**不需要**对敌方视角做 `1−x` 翻转（翻转符号错一次整列读反）。
 * 每行 = 敌方一个合法动作 + 我方最优应对后的胜率（升序，最危险在上）+ 该应对动作。
 *
 * 解析用 Gson（JVM 单测可跑，契约字段名有测试守着）。
 */
data class EnemyActionValuesUi(
    val ok: Boolean,
    /** matrix_rollout | matrix_valuenet。 */
    val source: String,
    val buildMs: Long,
    val myActionCount: Int,
    /** 按 myWinRate 升序（引擎已排序，解析不重排）。 */
    val rows: List<EnemyActionValueUi>,
) {
    companion object {
        /**
         * 解析引擎 JSON；`null`/空串/`{}`/`null` 字面量 → null（调用方降级为
         * 「暂无价值估算」，禁止用我方动作表反推冒充）。
         */
        fun parse(json: String?): EnemyActionValuesUi? {
            if (json.isNullOrBlank() || json == "null") return null
            val root = runCatching { JsonParser.parseString(json).asJsonObject }.getOrNull()
                ?: return null
            val ok = runCatching { root.get("ok")?.asBoolean ?: false }.getOrDefault(false)
            if (!ok) return null
            val rows = mutableListOf<EnemyActionValueUi>()
            root.get("enemy_actions")?.takeIf { it.isJsonArray }?.asJsonArray?.forEach { el ->
                val o = el.takeIf { it.isJsonObject }?.asJsonObject ?: return@forEach
                rows += EnemyActionValueUi(
                    actionId = o.get("action_id")?.asString ?: "",
                    label = o.get("label")?.asString ?: "",
                    myWinRate = o.get("my_win_rate")?.asDouble ?: 0.0,
                    bestResponseId = o.get("best_response_id")?.asString ?: "",
                    bestResponseLabel = o.get("best_response_label")?.asString ?: "",
                )
            }
            return EnemyActionValuesUi(
                ok = true,
                source = root.get("source")?.asString ?: "",
                buildMs = root.get("build_ms")?.asLong ?: 0L,
                myActionCount = root.get("my_action_count")?.asInt ?: 0,
                rows = rows,
            )
        }
    }
}

/** 单行：敌方动作 + 我方最优应对后的胜率。 */
data class EnemyActionValueUi(
    val actionId: String,
    val label: String,
    /** 我方胜率 [0,1]。 */
    val myWinRate: Double,
    val bestResponseId: String,
    val bestResponseLabel: String,
)
