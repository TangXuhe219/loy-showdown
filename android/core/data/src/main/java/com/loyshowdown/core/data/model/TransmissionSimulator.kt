package com.loyshowdown.core.data.model

import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext

/**
 * 传动模拟的唯一客户端查询入口（ADR-335 引擎单点 `transmissionSimulateJson` 的薄壳）。
 *
 * 当前实际实现效果：
 * - 入参 = 按槽序排列的「技能固有传动值」+「技能名（仅展示用）」，不接收任何等级/性格/个体值；
 * - 计算 100% 交给引擎（Rust `boundary_common::transmission` → 复用 `apply_transmission`），
 *   本类只做 JSON 编解码，**不含任何传动算法副本**（L1-016 / L1-018）；
 * - FFI 导出缺失（旧 .so）/ 解析失败 / 引擎返回 ok=false → 返回 null，由调用方显式降级提示
 *   「不可用」而不是「位置不变」（L1-019 禁静默近似）。
 *
 * 消费方（2026-11-25 · ADR-408 AD-1）：工具页 `TransmissionViewModel`（完整传动模拟）与
 * 配队编辑 `TeamEditViewModel`（技能 tab 内嵌只读预览），两处同一输入必同果。
 */
object TransmissionSimulator {

    /** 与引擎/工具页一致的默认模拟回合数（初始 + 5 回合）。 */
    const val DEFAULT_MAX_ROUNDS = 5

    /**
     * 执行传动模拟。
     *
     * @param initialValues 槽序对应的技能固有传动值（长度须与 [skillNames] 一致）
     * @param skillNames 槽序对应的技能名（仅用于结果表格展示）
     * @param maxRounds 模拟的自然回合数（默认 [DEFAULT_MAX_ROUNDS]）
     * @return 引擎结果；FFI 不可用 / 引擎拒绝 / JSON 解析失败时返回 null
     */
    suspend fun simulate(
        initialValues: List<Int>,
        skillNames: List<String>,
        maxRounds: Int = DEFAULT_MAX_ROUNDS,
    ): TransmissionResult? = withContext(Dispatchers.Default) {
        if (initialValues.isEmpty() || initialValues.size != skillNames.size) {
            return@withContext null
        }
        val input = buildString {
            append("{\"initialValues\":[")
            append(initialValues.joinToString(","))
            append("],\"skillNames\":[")
            append(skillNames.joinToString(",") { "\"${escapeJson(it)}\"" })
            append("],\"maxRounds\":")
            append(maxRounds)
            append("}")
        }
        // runCatching 覆盖 UnsatisfiedLinkError（旧 .so 缺导出）等 Throwable。
        val raw = runCatching {
            uniffi.loy_showdown_ffi.transmissionSimulateJson(input)
        }.getOrNull() ?: return@withContext null
        parseSimulation(raw)
    }

    /** 解析引擎 JSON：`{"ok":true,"simulation":{initialState,roundStates,lastChangedRound}}`。 */
    private fun parseSimulation(json: String): TransmissionResult? = runCatching {
        val out = org.json.JSONObject(json)
        if (!out.optBoolean("ok", false)) return@runCatching null
        val sim = out.getJSONObject("simulation")
        val initialArr = sim.getJSONArray("initialState")
        val roundArr = sim.getJSONArray("roundStates")

        fun readState(arr: org.json.JSONArray): TransmissionState {
            val slots = (0 until arr.length()).map { i ->
                val o = arr.getJSONObject(i)
                TransmissionSlot(
                    skillName = o.optString("skillName", ""),
                    transmission = o.optInt("transmission", 0),
                )
            }
            return TransmissionState(slots = slots)
        }

        TransmissionResult(
            initialState = readState(initialArr),
            roundStates = (0 until roundArr.length()).map { i -> readState(roundArr.getJSONArray(i)) },
            lastChangedRound = sim.optInt("lastChangedRound", 0),
        )
    }.getOrNull()

    /** JSON 字符串转义（技能名可能含引号/反斜杠）。 */
    private fun escapeJson(value: String): String =
        value.replace("\\", "\\\\").replace("\"", "\\\"")
}
