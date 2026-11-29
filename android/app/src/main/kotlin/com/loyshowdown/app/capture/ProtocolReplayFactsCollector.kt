package com.loyshowdown.app.capture

import android.util.Log
import org.json.JSONArray
import org.json.JSONObject

/**
 * 对局回放事实收集器（ADR-333 P2 · Android 接线 2026-11-22）。
 *
 * 实际实现效果（任务契约，diff 全在 Rust 单点做，本类只做**观测累计**）：
 * - 每拍（[ProtocolCaptureVpnService] 轮询循环 = `panelSnapshotJson` 同周期）观测一次：
 *   ① `kind="death"` 动作行（Rust `action_row_json` 已重投影 side/slot 1..6）→ 累计阵亡；
 *   ② `liveHp` 最新值 = 0 的槽 → 累计阵亡（与 ① 并集——HP 帧缺席的阵亡由动作行兜住，
 *      动作行未解出的由 HP 帧兜住；两者都是**协议源**，L1-020 零权级红线不涉及）；
 *   ③ 回合收束（`roundNo` 推进 = Rust `RoundAssembler` 已 Finalize）⇒ 记一行累计快照
 *      `{turn, myOnField, enemyOnField, hp, dead}`。
 * - 结算拍（`settleUsec > 0`）⇒ 补最后一行（末回合可能未收束）→ FFI
 *   `buildReplayFactsJson`（**单一实现**，core/ffi/src/replay_facts_build.rs）组装
 *   `replay_facts/v1`；空局/坏局由 FFI 拒绝（返回 null，不造空记录）。
 *
 * 纪律（任务写明）：
 * - `dead` 给**累计集合**，本类不做回合间 diff（Rust `ingest_snapshot` 单点做差，L1-016）；
 * - 未观测字段留缺（onField 出不了 1..6 就不带键；hp 未观测的槽不给条目），**禁补 0**（L1-019）；
 * - 槽位换算单点：协议槽 1..=6 → 契约槽 0..=5（`slot - 1`）；side "my"→0 / "enemy"→1。
 *
 * 线程：只被采集轮询协程（单线程）触达，无锁。
 *
 * ✅ 符合 L1-016（diff 单点在 Rust）、L1-019（未观测留缺不补 0）、F10（单一职责）
 */
internal class ProtocolReplayFactsCollector {

    companion object {
        private const val TAG = "ReplayFacts"
        /** 逐回合行上限（与契约 `battle_core::replay_facts::MAX_TURNS` 同口径）。 */
        private const val MAX_ROWS = 200
        private const val PLATFORM = "android"
    }

    /** 已收束回合的累计快照行（FFI 入参 `roundsJson` 的元素；JSON 字符串逐行持有）。 */
    private val rows = mutableListOf<String>()

    /** 已记录的最大回合号（收束检测游标；0 = 尚未记录）。 */
    private var lastRecordedTurn = 0

    /** 累计阵亡集合（"side:slot0"，side 0=我 1=敌；slot 0..=5）。只增不减（契约口径）。 */
    private val deadSet = sortedSetOf<String>()

    /** 当前收集的纪元（0 = 尚未开始）。 */
    private var capturedEpoch = 0L

    /**
     * FFI 装配口（默认 = `buildReplayFactsJson` 单一实现；JVM 单测注入替身）。
     * 抛 `FfiFlowException` = FFI 拒收（空局/坏局）⇒ 调用方不上传。
     */
    internal var factsBuilder: (battleId: String, platform: String, capturedAt: String, roundsJson: String) -> String =
        { battleId, platform, capturedAt, roundsJson ->
            uniffi.loy_showdown_ffi.buildReplayFactsJson(battleId, platform, capturedAt, roundsJson)
        }

    /** 已记录行数（诊断）。 */
    fun rowCount(): Int = rows.size

    /**
     * 新局边界复位（服务轮询循环的 `epoch != lastEpoch` 块调用；与 battleId 清空同拍）。
     */
    fun resetForEpoch(epoch: Long) {
        if (epoch == capturedEpoch) return
        capturedEpoch = epoch
        rows.clear()
        deadSet.clear()
        lastRecordedTurn = 0
    }

    /**
     * 每拍观测（收束检测 + 阵亡证据累计）。回合收束（`roundNo` 推进）时记一行。
     *
     * @param roundNo Rust 收束计数（= 最新已收束回合号；-1/0 = 未收束过）
     * @param lastTurn 最近回合提示（0x131a turn；诊断用，正常收束路径不用它）
     * @param actionsRaw 平铺动作行 JSON（≤128 行，`kind="death"` 行含重投影 side/slot）
     */
    fun observePoll(
        epoch: Long,
        roundNo: Int,
        lastTurn: Int,
        liveHp: List<ProtocolCaptureProbe.LiveHpRow>,
        actionsRaw: String,
        myActiveSlot: Int,
        enemyActiveSlot: Int,
    ) {
        if (epoch <= 0L) return
        if (epoch != capturedEpoch) resetForEpoch(epoch)
        accumulateDeaths(actionsRaw)
        accumulateHpZero(liveHp)
        // 收束点：roundNo 推进 ⇒ 该回合已 Finalize，当拍 HP/在场 ≈ 回合末状态。
        if (roundNo > lastRecordedTurn && roundNo > 0) {
            recordRow(roundNo, liveHp, myActiveSlot, enemyActiveSlot)
        }
    }

    /**
     * 结算拍组装（`settleUsec > 0` 且本纪元未上传时调用一次）。
     *
     * 末回合可能未走收束（结算帧先到）⇒ 先补 `max(roundNo, lastTurn)` 一行再组装。
     * 返回 `replay_facts/v1` JSON；null = 无可用回合（不造空记录，调用方跳过上传）。
     *
     * @param battleId 0x132c 结算 battleId（空 ⇒ null，FFI 也会拒）
     */
    fun buildFactsJsonOnSettle(
        battleId: String,
        lastTurn: Int,
        roundNo: Int,
        liveHp: List<ProtocolCaptureProbe.LiveHpRow>,
        myActiveSlot: Int,
        enemyActiveSlot: Int,
    ): String? {
        val id = battleId.trim()
        if (id.isEmpty()) {
            Log.i(TAG, "无 battleId（0x132c settle 块缺席）⇒ 不上传回放事实")
            return null
        }
        val finalTurn = maxOf(roundNo, lastTurn)
        if (finalTurn > lastRecordedTurn && finalTurn > 0) {
            recordRow(finalTurn, liveHp, myActiveSlot, enemyActiveSlot)
        }
        if (rows.isEmpty()) {
            Log.i(TAG, "本局无可用回合快照 ⇒ 不上传回放事实")
            return null
        }
        // 逐行 JSON 字符串 → 对象数组（`JSONArray.put(String)` 会存成字符串元素，
        // FFI 侧 serde 会拒收——必须 parse 成对象再入组）。
        val roundsJson = JSONArray().apply {
            rows.forEach { put(JSONObject(it)) }
        }.toString()
        val capturedAt = java.time.OffsetDateTime.now().toString()
        return try {
            factsBuilder(id, PLATFORM, capturedAt, roundsJson)
        } catch (e: uniffi.loy_showdown_ffi.FfiFlowException) {
            // FFI 拒收（battleId 空 / rounds 解析失败 / 全部回合 dropped）＝ 不上传，不造空记录。
            Log.w(TAG, "FFI 拒收回放事实（不上传）：${e.message}")
            null
        } catch (e: Throwable) {
            Log.w(TAG, "FFI 组装异常（不上传）：${e.message}")
            null
        }
    }

    // ── 内部：观测累计 ────────────────────────────────────────────────

    /** 记一行累计快照（turn / onField / hp 全量 / dead 累计集合）。 */
    private fun recordRow(
        turn: Int,
        liveHp: List<ProtocolCaptureProbe.LiveHpRow>,
        myActiveSlot: Int,
        enemyActiveSlot: Int,
    ) {
        if (rows.size >= MAX_ROWS) {
            Log.w(TAG, "回合行已达上限 $MAX_ROWS，后续回合不再记录（与契约 MAX_TURNS 同口径）")
            return
        }
        lastRecordedTurn = turn
        val row = JSONObject()
        row.put("turn", turn)
        // 出战位：协议槽 1..6 → 契约槽 0..5；出不了 1..6 = 未观测 ⇒ 不带键（禁补 0）。
        if (myActiveSlot in 1..6) row.put("myOnField", myActiveSlot - 1)
        if (enemyActiveSlot in 1..6) row.put("enemyOnField", enemyActiveSlot - 1)
        // HP：给**全量已观测槽**（契约明确「给全量也正确，只是体积大」；12 槽 ≤ 上限 24）。
        val hp = JSONArray()
        for (live in liveHp) {
            val value = live.hp ?: continue // 未观测 hp ⇒ 不给条目（禁补 0，L1-019）
            val side = sideIndex(live.side) ?: continue
            if (live.slot !in 1..6) continue
            hp.put(JSONArray().put(side).put(live.slot - 1).put(value))
        }
        row.put("hp", hp)
        val dead = JSONArray()
        for (key in deadSet) {
            val parts = key.split(":")
            dead.put(JSONArray().put(parts[0].toInt()).put(parts[1].toInt()))
        }
        row.put("dead", dead)
        rows.add(row.toString())
    }

    /** `kind="death"` 动作行 → 累计阵亡（side/slot 由 Rust `action_row_json` 读时重投影）。 */
    private fun accumulateDeaths(actionsRaw: String) {
        if (actionsRaw.isBlank()) return
        val arr = runCatching { JSONArray(actionsRaw) }.getOrNull() ?: return
        for (i in 0 until arr.length()) {
            val row = arr.optJSONObject(i) ?: continue
            if (row.optString("kind") != "death") continue
            val side = sideIndex(row.optString("target_side")) ?: continue
            val slot = row.optInt("slot", 0)
            if (slot !in 1..6) continue // 0 = 未解出（不猜）
            deadSet.add("$side:${slot - 1}")
        }
    }

    /** liveHp 最新值 = 0 的槽 → 累计阵亡（与动作行并集；hp 未观测 = null 不算死）。 */
    private fun accumulateHpZero(liveHp: List<ProtocolCaptureProbe.LiveHpRow>) {
        for (live in liveHp) {
            if (live.hp != 0) continue
            val side = sideIndex(live.side) ?: continue
            if (live.slot !in 1..6) continue
            deadSet.add("$side:${live.slot - 1}")
        }
    }

    /** "my"→0 / "enemy"→1；其它（空/未知）= null（不猜）。 */
    private fun sideIndex(side: String): Int? = when (side) {
        "my" -> 0
        "enemy" -> 1
        else -> null
    }
}
