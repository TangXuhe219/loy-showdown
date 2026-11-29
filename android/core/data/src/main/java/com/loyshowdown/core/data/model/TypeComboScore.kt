package com.loyshowdown.core.data.model

import com.google.gson.JsonObject

/**
 * 属性组合宇宙预算表行（ADR-131 契约消费端）。
 *
 * 实际实现效果：
 * - 数据源 assets/seed_data/type_combo_scores.json（pet_rating_gen 生成，171 行 =
 *   18 单 + 153 无序双属性组合固定参照系）；属性维分数与属性克制计算器「模拟属性」
 *   呈现同源同数，端侧只查表、禁止再造公式（L1-016/L1-018）；
 * - key 归一契约（与 Web typeComboScores.typeComboKeyOf 同实现）：英文名小写、
 *   去重、字典序升序、`+` 连接；双属性无序（防守面倍率乘积交换律）。
 */
data class TypeComboScore(
    val key: String,
    val types: List<String>,
    /** 负平均承伤倍率（越高防守面越好）。 */
    val raw: Double,
    /** 属性分（组合宇宙百分位 0~100）。 */
    val score: Int,
    /** 防守面名次（1 = 最好；同 raw 并列共享最优名次）。 */
    val rank: Int,
    val weaknesses: List<String>,
    val resists: List<String>,
    /** STAB 打击面画像（ADR-133 P1，小写规范键）：超效覆盖的防守属性集合。 */
    val stabSeCoverage: List<String>,
    /** 双抗缺口：两个 STAB 都打不动（≤0.5）的防守属性集合。 */
    val stabWalled: List<String>,
    /** 对 18 单属性均匀分布的期望择优倍率。 */
    val stabEvenExpected: Double,
) {
    companion object {
        /** 归一组合键（跨端契约）：小写、去重、字典序升序、`+` 连接；全非法 → 空串。 */
        fun keyOf(types: List<String>): String =
            types.map { it.trim().lowercase() }
                .filter { it.isNotEmpty() }
                .distinct()
                .sorted()
                .joinToString("+")

        /** 产物行解析（字段缺失容错；types 非 1~2 个 → null 拒收）。 */
        fun fromJson(o: JsonObject): TypeComboScore? {
            val key = o.get("key")?.takeIf { it.isJsonPrimitive }?.asString ?: return null
            val types = o.getAsJsonArray("types")?.map { it.asString } ?: return null
            if (types.size !in 1..2) return null
            return TypeComboScore(
                key = key,
                types = types,
                raw = o.get("raw")?.takeIf { it.isJsonPrimitive }?.asDouble ?: 0.0,
                score = o.get("score")?.takeIf { it.isJsonPrimitive }?.asInt ?: 0,
                rank = o.get("rank")?.takeIf { it.isJsonPrimitive }?.asInt ?: 0,
                weaknesses = o.getAsJsonArray("weaknesses")?.map { it.asString } ?: emptyList(),
                resists = o.getAsJsonArray("resists")?.map { it.asString } ?: emptyList(),
                stabSeCoverage = o.getAsJsonArray("stab_se_coverage")?.map { it.asString } ?: emptyList(),
                stabWalled = o.getAsJsonArray("stab_walled")?.map { it.asString } ?: emptyList(),
                stabEvenExpected = o.get("stab_even_expected")
                    ?.takeIf { it.isJsonPrimitive }?.asDouble ?: 0.0,
            )
        }
    }
}
