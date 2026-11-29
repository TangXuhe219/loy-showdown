package com.loyshowdown.app.overlay

import com.google.gson.JsonObject
import com.google.gson.JsonParser

/**
 * E1 三场景 DTO（引擎 `preview_skill_variants` 的 Kotlin 侧映射）。
 *
 * 数据层（[FloatingBattleEngineManager]）在 IO 线程解析后下发，UI 只读渲染
 * （L1-003 / L1-013）。字段与 wasm/FFI 契约同名同义（ADR-206 §3）。
 *
 * 解析用 Gson（而非 `org.json`）：同一份解析器在 JVM 单测里可直接跑，
 * 契约字段名有测试守着（`InferencePageModelTest`）。
 */
data class SkillVariantsUi(
    val ok: Boolean,
    val reason: String? = null,
    /** none | belief | enumerate。 */
    val rangeSource: String = "none",
    val normal: ScenarioNumbersUi? = null,
    /** 非应对技为 null。 */
    val counter: ScenarioNumbersUi? = null,
    val afterDefense: List<AfterDefenseUi> = emptyList(),
) {
    companion object {
        /** 解析引擎 JSON；解析失败/ok=false 时返回 ok=false 的空壳（UI 显示「演算中/不可用」）。 */
        fun parse(json: String): SkillVariantsUi {
            val root = runCatching { JsonParser.parseString(json).asJsonObject }.getOrNull()
                ?: return SkillVariantsUi(ok = false, reason = "invalid json")
            val ok = runCatching { root.get("ok")?.asBoolean ?: false }.getOrDefault(false)
            if (!ok) {
                val reason = runCatching { root.get("reason")?.asString }.getOrNull()
                return SkillVariantsUi(ok = false, reason = reason ?: "unknown")
            }
            val normal = root.get("normal")?.takeIf { it.isJsonObject }
                ?.asJsonObject?.let { ScenarioNumbersUi.of(it) }
            val counter = root.get("counter")?.takeIf { it.isJsonObject }
                ?.asJsonObject?.let { ScenarioNumbersUi.of(it) }
            val after = mutableListOf<AfterDefenseUi>()
            root.get("after_defense")?.takeIf { it.isJsonArray }?.asJsonArray?.forEach { el ->
                val o = el.takeIf { it.isJsonObject }?.asJsonObject ?: return@forEach
                after += AfterDefenseUi(
                    name = o.get("name")?.asString ?: "",
                    reduction = o.get("reduction")?.asDouble ?: 0.0,
                    damage = o.get("damage")?.asInt ?: 0,
                    hpPercent = o.get("hp_percent")?.asDouble ?: 0.0,
                )
            }
            return SkillVariantsUi(
                ok = true,
                rangeSource = root.get("range_source")?.asString ?: "none",
                normal = normal,
                counter = counter,
                afterDefense = after,
            )
        }
    }
}

/** 单场景数值（直接命中 / 应对成功）。 */
data class ScenarioNumbersUi(
    val damage: Int,
    val hpPercent: Double,
    val min: Double,
    val max: Double,
    val hitCount: Int = 1,
    val effectivePower: Int = 0,
) {
    companion object {
        fun of(o: JsonObject) = ScenarioNumbersUi(
            damage = o.get("damage")?.asInt ?: 0,
            hpPercent = o.get("hp_percent")?.asDouble ?: 0.0,
            min = o.get("hp_percent_min")?.asDouble ?: 0.0,
            max = o.get("hp_percent_max")?.asDouble ?: 0.0,
            hitCount = o.get("hit_count")?.asInt ?: 1,
            effectivePower = o.get("effective_power")?.asInt ?: 0,
        )
    }
}

/** 「被候选防御技挡下」一行。 */
data class AfterDefenseUi(
    val name: String,
    val reduction: Double,
    val damage: Int,
    val hpPercent: Double,
)

/**
 * 构造引擎 `SnapSkill` 形状入参（`preview_skill_variants` 用）。
 *
 * 数值来自技能目录（skills.json 种子库 = 引擎同一份真值），客户端不自行推导
 * 威力/属性（L1-018）。
 */
internal fun snapSkillJson(
    name: String,
    power: Int,
    type: String,
    category: String,
    energyCost: Int,
): String = JsonObject().apply {
    addProperty("name", name)
    addProperty("power", power)
    addProperty("type", type)
    addProperty("category", category)
    addProperty("energy_cost", energyCost)
}.toString()
