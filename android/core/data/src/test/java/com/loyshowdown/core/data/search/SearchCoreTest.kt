package com.loyshowdown.core.data.search

import com.google.gson.JsonObject
import com.google.gson.JsonParser
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

/**
 * 统一搜索核心（SearchCore）单测（ADR-121）—— 与 Web `tests/search-core.test.ts`
 * **执行同一份契约向量**（`SearchContractVectors.JSON`，源头 `tools/gen_search_assets.mjs`
 * 产出的 `docs/data/search_contract_vectors.json`）。
 *
 * 两部分：
 * 1. **契约向量**：双端同名同义回归锚（L1-012），任一端算法漂移即红；
 * 2. **真实表断言**：用生产拼音表 / 繁简表（非注入小表）验证端到端行为。
 *
 * ✅ 符合 L2-004（纯函数，可脱离平台单测）
 */
class SearchCoreTest {

    /** 向量 `fold` 字段 → 折叠函数（缺省 = 真实繁简表） */
    private fun foldFrom(obj: JsonObject?): SearchFoldFn {
        val map = obj?.getAsJsonObject("fold") ?: return SearchCore::foldTradChar
        val pairs = map.entrySet().associate { (k, v) -> k to v.asString }
        return { ch -> pairs[ch] ?: ch }
    }

    private val vectors = JsonParser.parseString(SearchContractVectors.JSON).asJsonObject

    @Test
    fun `契约向量 normalizeText`() {
        for (element in vectors.getAsJsonArray("normalize")) {
            val c = element.asJsonObject
            val input = c.get("in").asString
            val expected = c.get("out").asString
            assertEquals(
                "normalize(${input})",
                expected,
                SearchCore.normalizeText(input, foldFrom(c)),
            )
        }
    }

    @Test
    fun `契约向量 parseKeywords`() {
        for (element in vectors.getAsJsonArray("parseKeywords")) {
            val c = element.asJsonObject
            val query = c.get("query").asString
            val expected = c.getAsJsonArray("out").map { it.asString }
            assertEquals("parseKeywords($query)", expected, SearchCore.parseKeywords(query))
        }
    }

    @Test
    fun `契约向量 matchField`() {
        for (element in vectors.getAsJsonArray("matchField")) {
            val c = element.asJsonObject
            val field = c.get("field").asString
            val keyword = c.get("keyword").asString
            val expect = c.get("match").asBoolean
            val fold = foldFrom(c)
            // 注入式折叠：真实表覆盖简体查询，繁体用例先按注入表折叠双方再断言算法语义
            val actual = if (c.has("fold")) {
                SearchCore.matchField(
                    SearchCore.normalizeText(field, fold),
                    SearchCore.normalizeText(keyword, fold),
                )
            } else {
                SearchCore.matchField(field, keyword)
            }
            assertEquals("matchField($field, $keyword)", expect, actual)
        }
    }

    @Test
    fun `契约向量 filter`() {
        for (element in vectors.getAsJsonArray("filter")) {
            val c = element.asJsonObject
            val name = c.get("name").asString
            val items = c.getAsJsonArray("items").map { it.asJsonObject }
            val query = c.get("query").asString
            val expected = c.getAsJsonArray("expect").map { it.asString }
            val got = SearchCore.filter(items, query) { item ->
                item.getAsJsonArray("fields").map { if (it.isJsonNull) null else it.asString }
            }.map { it.get("id").asString }
            assertEquals(name, expected, got)
        }
    }

    @Test
    fun `契约向量 rank`() {
        for (element in vectors.getAsJsonArray("rank")) {
            val c = element.asJsonObject
            val name = c.get("name").asString
            val items = c.getAsJsonArray("fields").map { it.asJsonObject }
            val query = c.get("query").asString
            val expected = c.getAsJsonArray("expectOrder").map { it.asString }
            val got = SearchCore.rank(items, query) { item ->
                item.getAsJsonArray("fields").map { pair ->
                    pair.asJsonArray.let { it[0].asString to it[1].asInt }
                }
            }.map { it.item.get("id").asString }
            assertEquals(name, expected, got)
        }
    }

    @Test
    fun `真实表 多音字任一读音可命中`() {
        assertTrue(SearchCore.matchField("长耳兔", "chang"))
        assertTrue(SearchCore.matchField("长耳兔", "zhang"))
        assertTrue(SearchCore.pinyinMatch("长耳兔", "z"))
        assertFalse(SearchCore.pinyinMatch("长耳兔", "q"))
    }

    @Test
    fun `真实表 ü 折叠为 v`() {
        assertTrue(SearchCore.matchField("女娲", "nvwa"))
        assertTrue(SearchCore.matchField("女娲", "nüwa"))
        assertTrue(SearchCore.matchField("女娲", "NÜWA"))
    }

    @Test
    fun `真实表 繁体折叠（表源自 Rust 唯一真相源）`() {
        assertEquals("无敌战神dq", SearchCore.normalizeText("無敵戰神DQ"))
        assertTrue(SearchCore.matchField("无敌战神", "無敵"))
        assertTrue(SearchCore.matchField("無敵戰神", "wudi"))
    }

    @Test
    fun `真实表 零宽与全角与空白归一`() {
        val dirty = "霹雳\u200B迪迪"
        assertEquals("霹雳迪迪", SearchCore.normalizeText(dirty))
        assertTrue(SearchCore.matchField(dirty, "霹雳迪迪"))
        assertTrue(SearchCore.matchField(dirty, "pilididi"))
        assertTrue(SearchCore.matchField("火 龙", "火龙"))
        assertTrue(SearchCore.matchField("Full－Width", "full-width"))
        assertTrue(SearchCore.matchField("火龍", "火龙"))
        assertTrue(SearchCore.matchField("火龙", "火龍"))
    }

    @Test
    fun `拼音行走 末音节半截与首字母链`() {
        assertTrue(SearchCore.matchField("火龙", "huolo"))
        assertTrue(SearchCore.matchField("火龙", "hl"))
        assertTrue(SearchCore.matchField("超级火龙", "huolong"))
        assertFalse(SearchCore.matchField("火龙", "ong"))
        assertFalse(SearchCore.matchField("火龙", "hua"))
    }

    @Test
    fun `matchLevel 分级与 scoreItem 的 AND OR`() {
        assertEquals(0, SearchCore.matchLevel("火龙", "火龙"))
        assertEquals(1, SearchCore.matchLevel("火龙果", "火龙"))
        assertEquals(2, SearchCore.matchLevel("超级火龙", "火龙"))
        assertEquals(2, SearchCore.matchLevel("火龙", "hl"))
        assertNull(SearchCore.matchLevel("火龙", "水"))

        val keywords = SearchCore.parseKeywords("火龙 水")
        assertNull(SearchCore.scoreItem(listOf("火龙" to 0), keywords, SearchCore.KeywordMode.AND))
        val or = SearchCore.scoreItem(listOf("火龙" to 0), keywords, SearchCore.KeywordMode.OR)
        assertEquals(1, or?.matchedCount)
        assertEquals(listOf("火龙"), or?.matchedKeywords)
    }

    @Test
    fun `filter 空查询返回原列表引用`() {
        val items = listOf("a" to listOf<String?>("火龙"))
        assertTrue(SearchCore.filter(items, "   ") { it.second } === items)
        assertTrue(SearchCore.filter(items, ",，;；、") { it.second } === items)
    }

    @Test
    fun `matchAnyField 缺席字段容错`() {
        assertTrue(SearchCore.matchAnyField(listOf(null, "火龙"), "hl"))
        assertFalse(SearchCore.matchAnyField(listOf(null, null), "hl"))
    }
    // ── ADR-382：显式条件词排序（严格交集 / 显式并集） ─────────────────────────

    @Test
    fun `rankByTerms 默认严格交集——无单条全命中即空`() {
        val items = listOf("甲" to "回合结束返场", "乙" to "消耗能量", "丙" to "回合结束消耗能量")
        val hits = SearchCore.rankByTerms(items, listOf("回合结束", "能量")) { listOf(it.second to 0) }
        assertEquals(listOf("丙"), hits.map { it.item.first })
    }

    @Test
    fun `rankByTerms 显式并集（OR）——任一命中即入选`() {
        val items = listOf("甲" to "回合结束返场", "乙" to "消耗能量", "丙" to "无关")
        val hits = SearchCore.rankByTerms(items, listOf("回合结束", "能量"), SearchCore.KeywordMode.OR) {
            listOf(it.second to 0)
        }
        assertEquals(setOf("甲", "乙"), hits.map { it.item.first }.toSet())
    }

    @Test
    fun `rankByTerms 空条件词返回空`() {
        val items = listOf("甲" to "任意")
        assertTrue(SearchCore.rankByTerms(items, listOf("  ", "")) { listOf(it.second to 0) }.isEmpty())
    }
}
