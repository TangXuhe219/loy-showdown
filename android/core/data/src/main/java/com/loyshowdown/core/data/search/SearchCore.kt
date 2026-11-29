package com.loyshowdown.core.data.search

import java.util.concurrent.ConcurrentHashMap

/** 单字符繁→简折叠函数（默认走生成表；测试可注入小表） */
typealias SearchFoldFn = (String) -> String

/**
 * 统一搜索核心（SearchCore）—— 全应用唯一的「模糊搜索」契约实现（ADR-121）。
 *
 * # 为什么
 * 此前每个搜索栏各写一套判据（`contains(ignoreCase = true)` 或更弱），Android 端
 * **完全没有拼音能力**（无依赖、无表），同一查询在不同页面 / 不同端结果不同。
 * 本对象与 Web `searchCore.ts` **同名同义**（L1-012），双端单测执行同一份契约向量
 * （`docs/data/search_contract_vectors.json`），任一端漂移即红。
 *
 * # 契约（与 Web 逐条对应）
 * 1. **归一化 [normalizeText]**：全角 ASCII（U+FF01–FF5E）与全角空格 → 半角 → 删除零宽与全部空白
 *    → 繁体折简体（生成表 `SearchTables.TRAD_SIMP_TABLE`，源自 Rust `text_normalize.rs` 唯一真相源）
 *    → 拉丁小写（'ü' 折 'v'）。
 * 2. **关键词分割 [parseKeywords]**：全/半角逗号、全/半角分号、顿号、空白；trim + 归一化 + 去重（保序）。
 * 3. **单字段匹配 [matchField]**：归一化子串命中 **或** 拼音命中（关键词全为拉丁/数字时启用）：
 *    逐字读音对齐行走 —— 全拼（`huolong`）、首字母（`hl`）、多音字任一读音（`zhang` 命中「长耳兔」）、
 *    末音节半截（`huolo`）。
 * 4. **多关键词口径 [filter]**：AND 优先（每词都要命中该条），AND 空且词数 >1 回退 OR
 *    （命中词数降序、同数保持原序）；空查询返回原列表引用（Compose 重组友好）。
 * 5. **排序口径 [rank]**：匹配等级（0 精确 / 1 前缀 / 2 包含或拼音）×10 + 字段优先级，多词求和，
 *    越小越靠前（稳定排序）。
 * 6. **别名兜底 [filterWithAlias]**（ADR-129）：主字段有命中原样返回，**零命中且关键词非空**时
 *    才用社区俗称字段重跑（现有搜索结果一字不变）。
 * 7. **近名建议 [nameSimilarity] / [suggestNames]**（ADR-129 D4）：与 Rust `name_similarity`
 *    同算法（包含关系 1000+ / 字符集 Jaccard ×100，阈值 [SUGGEST_MIN_SCORE]，取 [SUGGEST_LIMIT] 条）。
 *
 * # 已知取舍（登记于 ADR-121）
 * - 不再支持「音节中间截断」查询（如 `ong` 命中「龙」）：拼音按音节/首字母对齐；
 * - 未收录字符（不在生成表内）不产出拼音，中文子串匹配不受影响；
 * - 拼音/繁简数据来自生成表（`SearchTables`），**不引入任何拼音运行时依赖、不逐字过 JNI**；
 *   OCR 名字比对的繁简链仍走 [com.loyshowdown.core.data.service.NameNormalizer]（未改动）。
 *
 * ✅ 符合 L1-012（跨语言同名同义契约）、L1-016（唯一实现 + 数据机械派生）、
 *    L2-004（纯逻辑，可脱离平台单测）、L2-011（唯一实现）
 */
object SearchCore {

    // ─────────────────────────────── 数据表 ───────────────────────────────

    /** 字符 → '读音1 读音2'（懒加载，仅首次搜索时解析） */
    private val pinyinMap: Map<String, String> by lazy { readTable(SearchTables.PINYIN_TABLE) }

    /** 繁体字 → 简体字（源自 Rust 唯一真相源） */
    private val tradMap: Map<String, String> by lazy { readTable(SearchTables.TRAD_SIMP_TABLE) }

    private fun readTable(raw: String): Map<String, String> {
        val map = HashMap<String, String>(SearchTables.PINYIN_ENTRIES * 2)
        for (entry in raw.split(';')) {
            val i = entry.indexOf(':')
            if (i > 0) map[entry.substring(0, i)] = entry.substring(i + 1)
        }
        return map
    }

    /** 字符读音列表（未收录返回 null） */
    private fun readingsOf(ch: String): List<String>? {
        val readings = pinyinMap[ch] ?: return null
        if (readings.isEmpty()) return null
        return readings.split(' ')
    }

    /** 默认繁→简折叠（原生库不可用时退化为原样，见 [NameNormalizer]） */
    fun foldTradChar(ch: String): String = tradMap[ch] ?: ch

    // ─────────────────────────────── 归一化 ───────────────────────────────

    /** 需删除的空白与零宽字符（U+2000–U+200F 覆盖 EN QUAD…HAIR SPACE 与零宽族） */
    private val BLANK = Regex("[\\u0009-\\u000d\\u0020\\u00a0\\u1680\\u2000-\\u200f\\u2028\\u2029\\u202f\\u205f\\u3000\\ufeff]")

    /**
     * 搜索归一化（比对双方都做；幂等）。
     * 全角→半角 → 去零宽/空白 → 繁折简 → 小写（'ü' 折 'v'）。
     */
    fun normalizeText(text: String, fold: SearchFoldFn = ::foldTradChar): String {
        val out = StringBuilder(text.length)
        var i = 0
        while (i < text.length) {
            val code = text.codePointAt(i)
            val ch = String(Character.toChars(code))
            i += ch.length
            val half = when {
                code in 0xFF01..0xFF5E -> (code - 0xFEE0).toChar().toString()
                code == 0x3000 -> " "
                else -> ch
            }
            if (BLANK.containsMatchIn(half)) continue
            out.append(fold(half))
        }
        return out.toString().lowercase().replace(UE, "v")
    }

    private val UE = Regex("[üǖǘǚǜ]")

    /** 关键词分割：全/半角逗号、全/半角分号、顿号、空白（trim + 归一化 + 去重保序） */
    private val SEPARATOR = Regex("[,，;；、\\u0009-\\u000d\\u0020\\u00a0\\u1680\\u2000-\\u200f\\u2028\\u2029\\u202f\\u205f\\u3000\\ufeff]+")

    fun parseKeywords(query: String): List<String> {
        if (query.isEmpty()) return emptyList()
        val result = LinkedHashSet<String>()
        for (raw in SEPARATOR.split(query)) {
            val kw = normalizeText(raw)
            if (kw.isNotEmpty()) result.add(kw)
        }
        return result.toList()
    }

    // ─────────────────────────────── 字段编译 ───────────────────────────────

    private class CompiledField(val norm: String) {
        /** 拼音行走片段（惰性构建；竞态下重复计算同值，读写用 volatile 保证可见性） */
        @Volatile
        var segments: List<List<String>>? = null
    }

    private val compileCache = ConcurrentHashMap<String, CompiledField>()
    private const val COMPILE_CACHE_LIMIT = 20000

    private fun compile(raw: String): CompiledField {
        val cached = compileCache[raw]
        if (cached != null) return cached
        if (compileCache.size >= COMPILE_CACHE_LIMIT) compileCache.clear()
        val entry = CompiledField(normalizeText(raw))
        compileCache[raw] = entry
        return entry
    }

    /** 拼音行走片段：拉丁/数字字符自成一节，汉字按读音成节，标点跳过 */
    private fun segmentsOf(entry: CompiledField): List<List<String>> {
        entry.segments?.let { return it }
        val segments = ArrayList<List<String>>(entry.norm.length)
        for (ch in entry.norm) {
            val single = ch.toString()
            if (isLatinOrDigit(single)) {
                segments.add(listOf(single))
            } else {
                readingsOf(single)?.let { segments.add(it) }
            }
        }
        entry.segments = segments
        return segments
    }

    private fun isLatinOrDigit(ch: String): Boolean {
        val c = ch[0]
        return (c in 'a'..'z') || (c in '0'..'9')
    }

    private val LATIN_ONLY = Regex("^[a-z0-9]+$")

    /** 拼音行走：逐节消费关键词（整读音 / 首字母 / 末音节半截） */
    private fun walk(segments: List<List<String>>, fi: Int, kw: String, ki: Int): Boolean {
        if (ki == kw.length) return true
        if (fi == segments.size) return false
        val remaining = kw.substring(ki)
        for (reading in segments[fi]) {
            if (remaining.startsWith(reading)) {
                val next = ki + reading.length
                if (next == kw.length) return true
                if (walk(segments, fi + 1, kw, next)) return true
            } else if (reading.startsWith(remaining)) {
                // 关键词在音节中间结束（打字过程：huolo → huolong）
                return true
            }
            if (reading[0] == kw[ki] && walk(segments, fi + 1, kw, ki + 1)) return true
        }
        return false
    }

    /** 仅拼音通道匹配（关键词须全为拉丁/数字；中文关键词恒 false） */
    fun pinyinMatch(field: String?, keyword: String): Boolean {
        if (field.isNullOrEmpty()) return false
        val kw = normalizeText(keyword)
        if (!LATIN_ONLY.matches(kw)) return false
        return pinyinMatchEntry(compile(field), kw)
    }

    private fun pinyinMatchEntry(entry: CompiledField, kw: String): Boolean {
        val segments = segmentsOf(entry)
        for (start in segments.indices) {
            if (walk(segments, start, kw, 0)) return true
        }
        return false
    }

    /** 匹配等级（关键词须已归一化）：0 精确 / 1 前缀 / 2 包含或拼音 / null 不匹配 */
    private fun levelOf(entry: CompiledField, kw: String): Int? {
        if (kw.isEmpty() || entry.norm.isEmpty()) return null
        if (entry.norm == kw) return 0
        if (entry.norm.startsWith(kw)) return 1
        if (entry.norm.contains(kw)) return 2
        if (LATIN_ONLY.matches(kw) && pinyinMatchEntry(entry, kw)) return 2
        return null
    }

    /** 单字段模糊匹配（归一化子串 + 拼音） */
    fun matchField(field: String?, keyword: String): Boolean = matchLevel(field, keyword) != null

    /** 单字段匹配等级（0 精确 / 1 前缀 / 2 包含或拼音 / null 不匹配） */
    fun matchLevel(field: String?, keyword: String): Int? {
        if (field.isNullOrEmpty()) return null
        return levelOf(compile(field), normalizeText(keyword))
    }

    /** 任一字段命中即真 */
    fun matchAnyField(fields: List<String?>, keyword: String): Boolean {
        val kw = normalizeText(keyword)
        return fields.any { !it.isNullOrEmpty() && levelOf(compile(it), kw) != null }
    }

    // ─────────────────────────── 多字段 / 多关键词 ───────────────────────────

    /** 多关键词组合模式：AND = 每词都要命中；OR = 任一词命中即可；AUTO = AND 空则 OR 回退 */
    enum class KeywordMode { AND, OR, AUTO }

    /** 匹配结果（score 越小越靠前；matchedCount = 命中关键词数） */
    data class MatchScore(val score: Int, val matchedCount: Int, val matchedKeywords: List<String>)

    /** 排序命中项 */
    data class RankedHit<T>(val item: T, val score: Int, val matchedCount: Int)

    /** 单条记录打分（关键词须已归一化） */
    private fun scoreItemNormalized(
        fields: List<Pair<String?, Int>>,
        keywords: List<String>,
        mode: KeywordMode,
    ): MatchScore? {
        var total = 0
        var matchedCount = 0
        val matchedKeywords = ArrayList<String>(keywords.size)
        for (kw in keywords) {
            var best: Int? = null
            for ((text, priority) in fields) {
                if (text.isNullOrEmpty()) continue
                val level = levelOf(compile(text), kw) ?: continue
                val score = level * 10 + priority
                if (best == null || score < best) best = score
            }
            if (best == null) {
                if (mode == KeywordMode.AND) return null
                continue
            }
            total += best
            matchedCount += 1
            matchedKeywords.add(kw)
        }
        return if (matchedCount > 0) MatchScore(total, matchedCount, matchedKeywords) else null
    }

    /**
     * 单条记录多关键词打分（AND 模式任一关键词全字段未命中即 null）。
     * 供需要「命中了几词 / 命中哪些词」的调用方（图鉴多条件、分组展示）使用。
     */
    @JvmOverloads
    fun scoreItem(
        fields: List<Pair<String?, Int>>,
        keywords: List<String>,
        mode: KeywordMode = KeywordMode.AND,
    ): MatchScore? = scoreItemNormalized(fields, keywords.map { normalizeText(it) }, mode)

    /**
     * 列表过滤（**全应用默认搜索口径**）：AND 优先 → OR 回退（命中词数降序、同数保持原序）。
     * 空查询返回原列表引用。
     */
    fun <T> filter(items: List<T>, query: String, fieldsOf: (T) -> List<String?>): List<T> {
        val keywords = parseKeywords(query)
        if (keywords.isEmpty()) return items
        val scored = items.map { item ->
            val fields = fieldsOf(item)
            var hitCount = 0
            for (kw in keywords) {
                if (fields.any { !it.isNullOrEmpty() && levelOf(compile(it), kw) != null }) hitCount += 1
            }
            item to hitCount
        }
        if (keywords.size > 1) {
            val andHits = scored.filter { (_, hit) -> hit == keywords.size }
            if (andHits.isNotEmpty()) return andHits.map { (item, _) -> item }
        }
        return scored
            .filter { (_, hit) -> hit > 0 }
            .sortedByDescending { (_, hit) -> hit }
            .map { (item, _) -> item }
    }

    /**
     * 列表过滤 + **别名兜底**（ADR-129 §2.5.1，与 Web `filterItemsWithAlias` 同名同义）。
     *
     * 为什么要分两轮：别名（社区俗称）匹配是「松散」语义，若与主字段同轮参与，
     * 搜「火」会因别名「火狗」把音速犬塞进任何宽查询结果里；两轮制保证**现有搜索结果
     * 一字不变**，只在「原词完全搜不到」时才让社区俗称救场
     * （与服务端 `/social/lineups` 的 alias-aware 兜底同口径）。
     *
     * @param aliasFieldsOf 为某条记录返回其俗称列表（由别名索引注入，通常
     *   `{ pet -> PetAliasRepository.aliasesFor(pet.pokedexNo.toLong(), pet.petName, pet.formName) }`）。
     *   空查询 / 主字段有命中 → 原样返回第一轮结果（不复制、不改序）。
     */
    fun <T> filterWithAlias(
        items: List<T>,
        query: String,
        fieldsOf: (T) -> List<String?>,
        aliasFieldsOf: (T) -> List<String?>,
    ): List<T> {
        val primary = filter(items, query, fieldsOf)
        if (primary.isNotEmpty()) return primary
        // 单字查询不触发别名兜底（ADR-129 §2.5）：否则「火」「狗」这类探索性单字会把一堆俗称捞出来
        if (normalizeText(query).length < ALIAS_MIN_QUERY_CHARS) return primary
        return filter(items, query, aliasFieldsOf)
    }

    /** 别名兜底的最小查询长度（归一化后字符数）；与 Web `ALIAS_MIN_QUERY_CHARS` 同值（契约常量）。 */
    const val ALIAS_MIN_QUERY_CHARS = 2

    // ───────────────────────── 近名建议（ADR-129 D4） ─────────────────────────

    /**
     * 名称相似度（对齐服务端 `ai_tools::pokedex::name_similarity` 与 Web
     * `searchCore.ts#nameSimilarity`，ADR-129 D4）：
     * 双方归一化后，包含关系 → `1000 + min(字符数)`（越长越具体越优先）；
     * 否则**字符集 Jaccard ×100**（交集/并集，整数除法向下取整）。空串 → 0。
     */
    fun nameSimilarity(name: String, needle: String): Int {
        val a = normalizeText(name)
        val b = normalizeText(needle)
        if (a.isEmpty() || b.isEmpty()) return 0
        if (a.contains(b) || b.contains(a)) {
            return 1000 + minOf(a.codePointCount(0, a.length), b.codePointCount(0, b.length))
        }
        val setA = codePointSet(a)
        val setB = codePointSet(b)
        var intersection = 0
        for (cp in setA) if (setB.contains(cp)) intersection += 1
        val union = setA.size + setB.size - intersection
        return if (union == 0) 0 else intersection * 100 / union
    }

    /** 去空白后的**码点集合**（对齐 Rust `HashSet<char>` / Web `new Set([...str])` 的码点语义）。 */
    private fun codePointSet(s: String): Set<Int> {
        val out = HashSet<Int>(s.length * 2)
        var i = 0
        while (i < s.length) {
            val cp = s.codePointAt(i)
            out.add(cp)
            i += Character.charCount(cp)
        }
        return out
    }

    /** 「你是不是要找」最低分（对齐服务端 `NEAR_NAME_MIN_SCORE`）。 */
    const val SUGGEST_MIN_SCORE = 34

    /** 建议条数上限（对齐服务端 `NEAR_NAME_LIMIT`）。 */
    const val SUGGEST_LIMIT = 5

    /**
     * 未命中时的近似名称建议（ADR-129 D4，本地计算，离线可用；与 Web `suggestNames` 同名同义）。
     *
     * 过滤低于 [SUGGEST_MIN_SCORE] 的候选、按原始名去重；排序：分数降序 → 同分按名称升序；
     * 取前 [limit] 条。空查询（归一化后为空）→ 空列表。
     */
    @JvmOverloads
    fun suggestNames(
        candidates: List<String>,
        query: String,
        limit: Int = SUGGEST_LIMIT,
    ): List<String> {
        val needle = normalizeText(query)
        if (needle.isEmpty()) return emptyList()
        val hits = ArrayList<Pair<String, Int>>()
        val seen = HashSet<String>()
        for (name in candidates) {
            if (name.isEmpty() || seen.contains(name)) continue
            val score = nameSimilarity(name, needle)
            if (score < SUGGEST_MIN_SCORE) continue
            seen.add(name)
            hits.add(name to score)
        }
        hits.sortWith(compareByDescending<Pair<String, Int>> { it.second }.thenBy { it.first })
        return hits.take(limit).map { it.first }
    }

    /**
     * 列表相关性排序（全局搜索等需要「最相关在前」的场景）：
     * AUTO（默认）先 AND，AND 空且多词回退 OR；score 升序稳定排序。
     *
     * 参数顺序说明：`fieldsOf` 置于末位以便 Kotlin 尾随 lambda 语法
     * （`SearchCore.rank(list, q) { it -> listOf(it.name to 0) }`），
     * 语义与 Web `rankItems(items, query, fieldsOf, options)` 一致（L1-012 同名同义）。
     */
    fun <T> rank(
        items: List<T>,
        query: String,
        mode: KeywordMode = KeywordMode.AUTO,
        fieldsOf: (T) -> List<Pair<String?, Int>>,
    ): List<RankedHit<T>> {
        val keywords = parseKeywords(query)
        if (keywords.isEmpty()) return emptyList()
        return rankNormalized(items, keywords, mode, fieldsOf)
    }

    /**
     * 按「显式条件词」排序（ADR-382，2026-11-22；与 Web `performGlobalSearchByTerms` 同名同义）。
     *
     * 语义：默认 [KeywordMode.AND]（每条条件都必须命中），**不再 AUTO 回退 OR**；
     * 需要并集时由调用方显式传 [KeywordMode.OR]（UI 上必须有可见的「放宽」标识）。
     * 条件词先归一化 + 去空 + 去重（保序）。
     */
    fun <T> rankByTerms(
        items: List<T>,
        terms: List<String>,
        mode: KeywordMode = KeywordMode.AND,
        fieldsOf: (T) -> List<Pair<String?, Int>>,
    ): List<RankedHit<T>> {
        val keywords = ArrayList<String>()
        for (raw in terms) {
            val norm = normalizeText(raw)
            if (norm.isNotEmpty() && !keywords.contains(norm)) keywords.add(norm)
        }
        if (keywords.isEmpty()) return emptyList()
        return rankNormalized(items, keywords, mode, fieldsOf)
    }

    /** 已归一化关键词的公共排序实现（AND/OR/AUTO 三态由 [mode] 决定）。 */
    private fun <T> rankNormalized(
        items: List<T>,
        keywords: List<String>,
        mode: KeywordMode,
        fieldsOf: (T) -> List<Pair<String?, Int>>,
    ): List<RankedHit<T>> {
        fun collect(active: KeywordMode): List<RankedHit<T>> {
            val hits = ArrayList<RankedHit<T>>()
            for (item in items) {
                val result = scoreItemNormalized(fieldsOf(item), keywords, active) ?: continue
                hits.add(RankedHit(item, result.score, result.matchedCount))
            }
            return hits.sortedBy { it.score }
        }

        return when (mode) {
            KeywordMode.AUTO -> {
                val andHits = collect(KeywordMode.AND)
                if (andHits.isNotEmpty() || keywords.size == 1) andHits else collect(KeywordMode.OR)
            }
            else -> collect(mode)
        }
    }
}
