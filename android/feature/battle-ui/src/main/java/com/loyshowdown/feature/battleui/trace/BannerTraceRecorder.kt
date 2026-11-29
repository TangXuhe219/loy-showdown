package com.loyshowdown.feature.battleui.trace

import android.content.Context
import com.google.gson.JsonArray
import com.google.gson.JsonObject
import com.loyshowdown.feature.battleui.contract.BattleBannerParserContract
import java.io.File
import java.util.concurrent.Executors

/**
 * 横幅识别流 JSONL 落盘（ADR-103 批 A2 · Android 版 ADR-098 原料口径，2026-10-12）。
 *
 * **实际实现效果**：战斗中横幅区域的每一段 OCR 原文（**含未过句式门控的**——新错字形态
 * 只能从门控失败行发现，ADR-100 错字表 220+ 例即同类原料）按行追加到
 * `filesDir/banners/banner_trace.jsonl`，一行一条 JSON：
 *
 * ```
 * {"ts":毫秒,"scene":"battle_4skills","side":"MY","raw":"…OCR原文…","gate":true,
 *  "ev":"UseSkill","pet":"裘卡","petResolved":true,"skill":"毒囊","trait":null,
 *  "noise":false,"cands":["毒囊",…],"sid":"s1728…"}
 * ```
 *
 * 用途（离线，工具侧）：①`BANNER_OCR_REPLACE` 错字表增补依据（raw 与解析结果对照）；
 * ②技能名/精灵名对表原料（raw 段 × 闭集候选 × 收敛结果可完整重放——[BattleTrace.rowJson]
 * 的 `raw`+`cands` 即纯函数重放的入参）；③解析质量统计。**本文件仅落本机，不自动上传**。
 *
 * 纪律（对齐 ADR-098 Windows 识别流）：
 * - append-only 追加 + 单文件容量上限滚动（`banner_trace.jsonl` → `.jsonl.1` 覆盖旧代，
 *   最坏占两代容量）；
 * - **近期签名去重**：同（side|gate|raw|事件类型）在最近 24 条内出现过即跳过
 *   （横幅文本跨帧残留与交替帧轮换均不刷行）；
 * - 识别热路径零阻塞：写盘在单线程守护 executor 异步执行（[record]），丢弃不做背压。
 *
 * ✅ 符合 L1-003（IO 与解析解耦，本类不参与解析）、L2-004（行构建/去重/滚动纯逻辑可 JVM 单测）
 */
class BannerTraceRecorder internal constructor(
    private val dir: File,
    private val maxBytes: Long = DEFAULT_MAX_BYTES,
    private val clock: () -> Long = System::currentTimeMillis,
) {

    /** 异步落盘（识别热路径调用；连续重复与写盘失败均静默，不阻塞不抛出）。 */
    fun record(
        scene: String?,
        side: BattleBannerParserContract.Side,
        raw: String,
        gate: Boolean,
        event: BattleBannerParserContract.BattleEvent?,
        candidates: List<String>,
        sessionId: String,
    ) {
        if (raw.isBlank()) return
        executor.execute {
            runCatching { recordSync(scene, side, raw, gate, event, candidates, sessionId) }
        }
    }

    /**
     * 同步落盘（[record] 的 executor 线程体；单测直调保证确定性）。
     * **近期签名去重**：同（side|gate|raw|事件类型）在最近 [MAX_RECENT_SIGS] 条内出现过
     * 即跳过——横幅文本跨帧残留不刷行，且兼容交替帧（横幅↔面板噪声轮换）与多事件行
     * （同 raw 多行各自成行）。状态仅 executor 线程与单测线程触碰，无需加锁。
     */
    internal fun recordSync(
        scene: String?,
        side: BattleBannerParserContract.Side,
        raw: String,
        gate: Boolean,
        event: BattleBannerParserContract.BattleEvent?,
        candidates: List<String>,
        sessionId: String,
    ) {
        if (raw.isBlank()) return
        val sig = "${side.name}|$gate|$raw|${event?.javaClass?.simpleName ?: "-"}"
        if (!recentSigs.add(sig)) return
        if (recentSigs.size > MAX_RECENT_SIGS) recentSigs.remove(recentSigs.first())
        runCatching {
            dir.mkdirs()
            val file = File(dir, FILE_NAME)
            if (file.length() > maxBytes) rotate(file)
            file.appendText(BannerTrace.rowJson(clock(), scene, side, raw, gate, event, candidates, sessionId).toString() + "\n")
        }
    }

    /** 容量滚动：当前代改名为 `.1`（旧 `.1` 直接覆盖删除，仅保留两代）。 */
    private fun rotate(file: File) {
        val prev = File(dir, "$FILE_NAME.1")
        if (prev.exists()) prev.delete()
        file.renameTo(prev)
    }

    companion object {
        internal const val FILE_NAME = "banner_trace.jsonl"

        /** 单代容量上限（10MB；滚动后最坏两代 ≈20MB）。 */
        internal const val DEFAULT_MAX_BYTES: Long = 10L * 1024 * 1024

        /** 近期签名去重窗口（覆盖交替帧轮换与多事件行的签名数上界）。 */
        internal const val MAX_RECENT_SIGS = 24

        private val executor = Executors.newSingleThreadExecutor { r ->
            Thread(r, "banner-trace").apply { isDaemon = true }
        }

        /** 进程级单例（悬浮球手动/自动两条识别路径共用 VM，但 recorder 线程与去重态须全局唯一）。 */
        @Volatile
        private var instance: BannerTraceRecorder? = null

        fun default(context: Context): BannerTraceRecorder =
            instance ?: synchronized(this) {
                instance ?: BannerTraceRecorder(File(context.filesDir, "banners")).also { instance = it }
            }
    }

    private val recentSigs = LinkedHashSet<String>()
}

/**
 * 行构建纯函数（单测锚点）：事件 → 行字段映射与候选集快照。
 * `raw` + `cands` 保留完整 = 离线可重放对齐过程（严格档/闭集档命中的判定可由
 * [com.loyshowdown.feature.battleui.contract.BannerFuzzyAlign] 纯函数复算）。
 */
internal object BannerTrace {

    fun rowJson(
        ts: Long,
        scene: String?,
        side: BattleBannerParserContract.Side,
        raw: String,
        gate: Boolean,
        event: BattleBannerParserContract.BattleEvent?,
        candidates: List<String>,
        sessionId: String,
    ): JsonObject {
        val row = JsonObject()
        row.addProperty("ts", ts)
        scene?.let { row.addProperty("scene", it) }
        row.addProperty("side", side.name)
        row.addProperty("raw", raw)
        row.addProperty("gate", gate)
        when (event) {
            is BattleBannerParserContract.Switch -> {
                row.addProperty("ev", "Switch")
                row.addProperty("pet", event.pet?.label)
                row.addProperty("petResolved", event.pet != null)
            }
            is BattleBannerParserContract.UseSkill -> {
                row.addProperty("ev", "UseSkill")
                row.addProperty("pet", event.pet?.label)
                row.addProperty("petResolved", event.pet != null)
                row.addProperty("skill", event.skillName)
                row.addProperty("counter", event.isCounter)
            }
            is BattleBannerParserContract.TraitEffect -> {
                row.addProperty("ev", "TraitEffect")
                row.addProperty("trait", event.traitName)
            }
            is BattleBannerParserContract.Surrendered -> row.addProperty("ev", "Surrendered")
            is BattleBannerParserContract.Fainted -> {
                row.addProperty("ev", "Fainted")
                row.addProperty("pet", event.pet?.label)
                row.addProperty("petResolved", event.pet != null)
                // magicOwner 补充信号的留痕（用户 2026-10-12 定案：你的=玩家方/对手的=对方，损耗方口径）
                row.addProperty("magicOwner", event.magicOwner?.name)
                row.addProperty("magicNoLoss", event.magicNoLoss)
            }
            is BattleBannerParserContract.Unknown -> {
                row.addProperty("ev", "Unknown")
                row.addProperty("noise", event.droppedAsNoise)
            }
            null -> {} // 门控失败行（gate=false）无解析产物
        }
        val cands = JsonArray()
        candidates.forEach { cands.add(it) }
        row.add("cands", cands)
        if (sessionId.isNotEmpty()) row.addProperty("sid", sessionId)
        return row
    }
}
