package com.loyshowdown.app.capture

/**
 * 横幅施放证据环形缓存（ADR-211 · 对齐桌面 ADR-210 `bannerEvidence`）。
 *
 * 背景：未收录技能（如 `7160380`）的名字只能来自**人看到的横幅原文**
 * （`先距的加油蟹使出了會4加油！`）。ADR-189 旧实现只允许「图鉴已有的名字」，
 * 未收录 id 连选中都不行 ⇒ 用户永远只能看 `技能#id`。
 *
 * 本对象做两件事：
 * 1. **采集当刻留存**横幅原文（不管名字是否在图鉴内），保留最近 [CAP] 条；
 * 2. 供回合行动行构建时按**施放时刻**（Rust 行的 `t_wall_usec`）取最近证据并在行上冻结
 *    （用户数秒后才长按改名，横幅早被下一帧覆盖——不能等到保存时再找）。
 *
 * 证据只作**显示名的可信层级**（tier）与审计留痕：不上传、不写协议真值/引擎/账本/
 * 统计/训练。名字真值仍由人给（视觉只做辅助，CORR-RECOG-020 不变）。
 *
 * ✅ 符合 L1-016（证据提取规则单点：判定/派生在 Rust `battle_protocol::banner_evidence`，
 *    本对象只做"原文留存 + 时间取近"）
 */
object BannerEvidenceRing {

    /** 一条横幅证据（原文留存，非"已认定的名字"）。 */
    data class Evidence(
        /** 「使出了」之后的尾段（去尾部标点；保留 OCR 噪声）。 */
        val tail: String,
        /** 整条横幅原文。 */
        val raw: String,
        /** 采集时刻（epoch ms，与协议 `t_wall_usec/1000` 同钟）。 */
        val atMs: Long,
    ) {
        /** 传给 FFI 的证据载荷（键名与 Rust `SkillNameEvidencePayload` 对齐）。 */
        fun toJson(): String =
            """{"tail":${quote(tail)},"raw":${quote(raw)},"observedAt":$atMs}"""

        private fun quote(value: String): String {
            val sb = StringBuilder("\"")
            for (ch in value) {
                when (ch) {
                    '\\' -> sb.append("\\\\")
                    '"' -> sb.append("\\\"")
                    '\n' -> sb.append("\\n")
                    '\r' -> sb.append("\\r")
                    '\t' -> sb.append("\\t")
                    else -> if (ch < ' ') sb.append(String.format("\\u%04x", ch.code)) else sb.append(ch)
                }
            }
            return sb.append('"').toString()
        }
    }

    /** 环形容量（对局内每秒最多 1~2 条横幅，24 条足以覆盖一回合）。 */
    private const val CAP = 24
    /** 尾段长度上限（技能名规范上限 14 字，留 OCR 噪声余量）。 */
    private const val TAIL_MAX = 24
    private val TRAILING_JUNK = charArrayOf(
        '！', '!', '。', '，', ',', '、', ' ', '\u3000', '~', '～', '…',
    )
    /** 证据与施放时刻的匹配窗口（横幅是动画式出现，OCR 可能晚几百毫秒）。 */
    const val MATCH_WINDOW_MS = 6_000L

    private val items = ArrayDeque<Evidence>()

    /** 记录一条横幅原文；提取失败（无「使出了」/空尾段）静默跳过。 */
    @Synchronized
    fun record(raw: String, atMs: Long = System.currentTimeMillis()) {
        val tail = extractCastTail(raw) ?: return
        if (tail.isEmpty()) return
        items.addLast(Evidence(tail = tail, raw = raw.trim(), atMs = atMs))
        while (items.size > CAP) {
            items.removeFirst()
        }
    }

    /**
     * 取与施放时刻最近的证据（默认 ±[MATCH_WINDOW_MS]）；无证据返回 null。
     *
     * 已知近似：同一窗口内多条施放时可能取到相邻那条的横幅原文（ADR-210 §7 同口径）——
     * 因此它只用于 tier 派生（人给的名字必须与该文本相符才升 evidence），不作真值。
     */
    @Synchronized
    fun evidenceNear(tWallUsec: Long, windowMs: Long = MATCH_WINDOW_MS): Evidence? {
        if (tWallUsec <= 0L) return null
        val targetMs = tWallUsec / 1000L
        var best: Evidence? = null
        var bestDelta = Long.MAX_VALUE
        for (item in items) {
            val delta = kotlin.math.abs(item.atMs - targetMs)
            if (delta <= windowMs && delta < bestDelta) {
                best = item
                bestDelta = delta
            }
        }
        return best
    }

    /** 新局/停止时清空（证据只对本局有意义）。 */
    @Synchronized
    fun reset() {
        items.clear()
    }

    /** 当前留存条数（诊断用）。 */
    @Synchronized
    fun size(): Int = items.size

    /**
     * 从横幅原文提取施放尾段（纯函数）：取**最后一个**「使出了」之后的文本，剥尾部标点。
     * 提取失败返回 null——调用方跳过，不猜。
     */
    fun extractCastTail(raw: String): String? {
        val text = raw.trim()
        val marker = text.lastIndexOf("使出了")
        if (marker < 0) return null
        var tail = text.substring(marker + 3).trim()
        while (tail.isNotEmpty() && TRAILING_JUNK.contains(tail.last())) {
            tail = tail.dropLast(1)
        }
        if (tail.isEmpty()) return null
        return if (tail.length > TAIL_MAX) tail.take(TAIL_MAX) else tail
    }
}
