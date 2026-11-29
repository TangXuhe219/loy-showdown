package com.loyshowdown.spectate.core.harvest

import java.io.File
import java.util.Base64

/**
 * 排行帧解析（ADR-431；纯 JVM，可单测）。
 *
 * 只做一件事：从 `battle_replay/v1` 每行的 `plain_b64` 里取出排行 key 的**族系号**
 * （protobuf key.field 3），用于「本轮是否出现新族系」的到底检测。
 *
 * 口径与主应用一致（2026-11-20 实机踩坑）：**不用 payload 去重**——末尾空榜
 * （view_count=0）与实时榜单内容每次都可能不同，会让同族系被判成「新的」导致无限循环；
 * 族系号是稳定键。
 */
object RankFrames {

    private const val MSG_TYPE_RANK = 1170
    private val PLAIN_B64 = Regex("\"plain_b64\"\\s*:\\s*\"([^\"]+)\"")
    private val MSG_TYPE_TAG = "\"msg_type\":$MSG_TYPE_RANK"

    /** 统计 [lines] 中出现的**新**族系数（就地更新 [seen]）。 */
    fun countNewFamilies(lines: Sequence<String>, seen: MutableSet<Int>): Int {
        var fresh = 0
        for (line in lines) {
            if (!line.contains(MSG_TYPE_TAG)) continue
            val b64 = PLAIN_B64.find(line)?.groupValues?.getOrNull(1) ?: continue
            val family = familyOf(b64) ?: continue
            if (seen.add(family)) fresh += 1
        }
        return fresh
    }

    /** 文件版；文件不存在或读取失败返回 0（调用方自行判空）。 */
    fun countNewFamilies(file: File, seen: MutableSet<Int>): Int = try {
        file.useLines { countNewFamilies(it, seen) }
    } catch (_: Exception) {
        0
    }

    /** 从 `plain_b64` 解出族系号；格式不符返回 null。 */
    fun familyOf(plainB64: String): Int? {
        val raw = runCatching { Base64.getDecoder().decode(plainB64) }.getOrNull() ?: return null
        return familyOfRaw(raw)
    }

    /** 原始 TGCP 帧（已解密）→ 族系号；可单测的入口。 */
    fun familyOfRaw(raw: ByteArray): Int? {
        if (raw.size < 12) return null
        if (raw[0].toInt() != 0 || raw[1].toInt() != 0) return null
        if (raw[4] != 0x55.toByte() || raw[5] != 0xaa.toByte()) return null
        var body = raw.copyOfRange(10, raw.size)
        if (body.size >= 6 && String(body, body.size - 6, 5, Charsets.US_ASCII) == "tsf4g") {
            body = body.copyOfRange(0, body.size - 6)
        }
        val key = fieldBytes(body, 2) ?: return null
        return fieldVarint(key, 3)
    }

    // ── protobuf 基础读取（只读不写；越界/非法一律 null）──────────────────

    internal fun varintAt(b: ByteArray, start: Int): Pair<Long, Int>? {
        var i = start
        var shift = 0
        var v = 0L
        while (i < b.size && shift < 64) {
            val c = b[i].toInt() and 0xff
            i += 1
            v = v or ((c and 0x7f).toLong() shl shift)
            if (c and 0x80 == 0) return v to i
            shift += 7
        }
        return null
    }

    internal fun fieldBytes(b: ByteArray, field: Int): ByteArray? {
        var i = 0
        while (i < b.size) {
            val (key, next) = varintAt(b, i) ?: return null
            i = next
            val f = (key shr 3).toInt()
            when ((key and 7L).toInt()) {
                0 -> i = varintAt(b, i)?.second ?: return null
                2 -> {
                    val (len, dataStart) = varintAt(b, i) ?: return null
                    val end = dataStart + len.toInt()
                    if (end > b.size) return null
                    if (f == field) return b.copyOfRange(dataStart, end)
                    i = end
                }
                5 -> i += 4
                1 -> i += 8
                else -> return null
            }
        }
        return null
    }

    internal fun fieldVarint(b: ByteArray, field: Int): Int? {
        var i = 0
        while (i < b.size) {
            val (key, next) = varintAt(b, i) ?: return null
            i = next
            val f = (key shr 3).toInt()
            when ((key and 7L).toInt()) {
                0 -> {
                    val (value, after) = varintAt(b, i) ?: return null
                    if (f == field) return value.toInt()
                    i = after
                }
                2 -> {
                    val (len, dataStart) = varintAt(b, i) ?: return null
                    i = dataStart + len.toInt()
                }
                5 -> i += 4
                1 -> i += 8
                else -> return null
            }
        }
        return null
    }
}
