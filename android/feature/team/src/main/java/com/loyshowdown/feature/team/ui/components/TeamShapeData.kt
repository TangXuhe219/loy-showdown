package com.loyshowdown.feature.team.ui.components

import com.google.gson.JsonObject

/** 单轴展示数据；value 已 clamp 到 0..1。 */
data class TeamShapeAxisData(
    val key: String,
    val label: String,
    val value: Double,
    val evidence: List<String>,
)

/** 队伍画像展示数据（ADR-465）；缺失/空轴返回 null，不补 0。 */
data class TeamShapeData(
    val x: Double,
    val y: Double,
    val axes: List<TeamShapeAxisData>,
)

/**
 * 解析引擎 `team_shape`（契约 §3.3g）。
 *
 * 只做结构读取与 0..1 clamp；坐标/轴缺失时返回 null（不画全 0 雷达）。
 */
fun parseTeamShape(analysis: JsonObject): TeamShapeData? {
    val shape = analysis.get("team_shape")?.takeIf { it.isJsonObject }?.asJsonObject ?: return null
    val map = shape.get("map")?.takeIf { it.isJsonObject }?.asJsonObject ?: return null
    val axes = shape.get("axes")?.takeIf { it.isJsonArray }?.asJsonArray ?: return null

    val parsed = (0 until axes.size()).mapNotNull { i ->
        val axis = axes.get(i).takeIf { it.isJsonObject }?.asJsonObject ?: return@mapNotNull null
        val raw = axis.get("value")?.takeIf { it.isJsonPrimitive }?.asDouble ?: return@mapNotNull null
        val key = axis.get("key")?.takeIf { it.isJsonPrimitive }?.asString ?: ""
        val label = axis.get("label")?.takeIf { it.isJsonPrimitive }?.asString ?: key
        val evidence = axis.get("evidence")
            ?.takeIf { it.isJsonArray }
            ?.asJsonArray
            ?.mapNotNull { it.takeIf { e -> e.isJsonPrimitive }?.asString }
            .orEmpty()
        TeamShapeAxisData(
            key = key,
            label = label,
            value = if (raw.isFinite()) raw.coerceIn(0.0, 1.0) else 0.0,
            evidence = evidence,
        )
    }
    if (parsed.isEmpty()) return null

    val x = map.get("x")?.takeIf { it.isJsonPrimitive }?.asDouble ?: 0.5
    val y = map.get("y")?.takeIf { it.isJsonPrimitive }?.asDouble ?: 0.5
    return TeamShapeData(
        x = if (x.isFinite()) x.coerceIn(0.0, 1.0) else 0.5,
        y = if (y.isFinite()) y.coerceIn(0.0, 1.0) else 0.5,
        axes = parsed,
    )
}
