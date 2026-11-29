package com.loyshowdown.core.data.search

import com.loyshowdown.core.data.search.SearchCore.SUGGEST_LIMIT
import com.loyshowdown.core.data.search.SearchCore.SUGGEST_MIN_SCORE
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNotEquals
import org.junit.Assert.assertSame
import org.junit.Assert.assertTrue
import org.junit.Test

/**
 * 搜索核心「别名兜底 + 近名建议」单测（ADR-129）。
 *
 * 覆盖（与 Web `searchCore.ts#filterItemsWithAlias` / `nameSimilarity` / `suggestNames`
 * 同名同义，L1-012）：
 * 1. 别名**只在主字段零命中时**参与——主字段有命中时结果与 [SearchCore.filter] 完全一致；
 * 2. 空查询返回原列表引用（Compose 重组友好）；
 * 3. 打分两通道：包含关系（1000+min 字符数）与字符集 Jaccard ×100（整数向下取整）；
 * 4. 建议排序：分数降序 → 同分按名称升序；阈值 34 过滤；limit 截断。
 *
 * ✅ 符合 L2-004（纯逻辑，可脱离平台单测）
 */
class SearchAliasCoreTest {

    /** 测试用记录（模拟图鉴形态行：主字段 = 精灵名/形态名，别名字段 = 社区俗称）。 */
    private data class Row(
        val petName: String,
        val formName: String,
        val aliases: List<String>,
    )

    private val rows = listOf(
        Row("音速犬", "音速犬", listOf("火狗", "狗子")),
        Row("寂灭骨龙", "寂灭骨龙", listOf("骨龙")),
        Row("大头骨龙", "大头骨龙", emptyList()),
    )

    private val primary: (Row) -> List<String?> = { listOf(it.petName, it.formName) }
    private val alias: (Row) -> List<String?> = { it.aliases }

    // ───────────────────── 1. 别名只在零命中时生效 ─────────────────────

    @Test
    fun `主字段有命中时结果与 filter 完全一致`() {
        val query = "骨龙"
        val expected = SearchCore.filter(rows, query, primary)
        val actual = SearchCore.filterWithAlias(rows, query, primary, alias)
        // 主字段零命中才允许别名兜底——本例主字段命中「寂灭骨龙/大头骨龙」，
        // 结果必须与一轮 filter 逐项一致（别名「骨龙」不得额外放行/改变顺序）
        assertEquals(expected, actual)
        assertEquals(listOf("寂灭骨龙", "大头骨龙"), actual.map { it.petName })
    }

    @Test
    fun `主字段零命中且别名字段命中时别名兜底生效`() {
        val query = "火狗"
        // 一轮：主字段零命中
        assertTrue(SearchCore.filter(rows, query, primary).isEmpty())
        // 二轮：别名「火狗」命中音速犬
        val actual = SearchCore.filterWithAlias(rows, query, primary, alias)
        assertEquals(listOf("音速犬"), actual.map { it.petName })
    }

    @Test
    fun `主字段与别名双零命中时返回空`() {
        val actual = SearchCore.filterWithAlias(rows, "不存在的怪名", primary, alias)
        assertTrue(actual.isEmpty())
    }

    @Test
    fun `单字查询不触发别名兜底（防宽查询放大，ADR-129 第 2 条约束）`() {
        // 「火」：主字段零命中，若走别名轮会被别名「火狗」带出音速犬 → 规则要求仍为空
        val actual = SearchCore.filterWithAlias(rows, "火", primary, alias)
        assertTrue(actual.isEmpty())
        // 两字以上才放开（「火狗」仍能兜底）
        assertEquals(listOf("音速犬"), SearchCore.filterWithAlias(rows, "火狗", primary, alias).map { it.petName })
        assertEquals(2, SearchCore.ALIAS_MIN_QUERY_CHARS)
    }

    @Test
    fun `多关键词查询：主字段零命中时整个查询走别名轮`() {
        val query = "火狗,狗子"
        assertTrue(SearchCore.filter(rows, query, primary).isEmpty())
        val actual = SearchCore.filterWithAlias(rows, query, primary, alias)
        assertEquals(listOf("音速犬"), actual.map { it.petName })
    }

    // ───────────────────── 2. 空查询返回原引用 ─────────────────────

    @Test
    fun `空查询返回原列表引用`() {
        val actual = SearchCore.filterWithAlias(rows, "", primary, alias)
        assertSame(rows, actual)
        // 仅分隔符（归一化后无有效关键词）同样原样返回
        assertSame(rows, SearchCore.filterWithAlias(rows, " ,、；", primary, alias))
    }

    // ───────────────────── 3. 相似度打分两通道 ─────────────────────

    @Test
    fun `包含关系得 1000 加较短方字符数`() {
        // 「骨龙」被「寂灭骨龙」包含 → 1000 + min(4, 2) = 1002
        assertEquals(1002, SearchCore.nameSimilarity("寂灭骨龙", "骨龙"))
        // 反向包含同样成立（对称）
        assertEquals(1002, SearchCore.nameSimilarity("骨龙", "寂灭骨龙"))
        // 完全相等：双方等长 → 1000 + 长度
        assertEquals(1002, SearchCore.nameSimilarity("骨龙", "骨龙"))
    }

    @Test
    fun `无包含关系时用字符集 Jaccard 乘 100 向下取整`() {
        // {音,速,犬} ∩ {音,速,狗} = 2，并集 4 → 50
        assertEquals(50, SearchCore.nameSimilarity("音速犬", "音速狗"))
        // {火,狗} ∩ {火,龙} = 1，并集 3 → 33（地板除）
        assertEquals(33, SearchCore.nameSimilarity("火狗", "火龙"))
        // 无交集 → 0
        assertEquals(0, SearchCore.nameSimilarity("火狗", "冰猫"))
    }

    @Test
    fun `空串或归一化后为空返回 0`() {
        assertEquals(0, SearchCore.nameSimilarity("", "火狗"))
        assertEquals(0, SearchCore.nameSimilarity("火狗", ""))
        // 全空白归一化后为空
        assertEquals(0, SearchCore.nameSimilarity("  ", "火狗"))
    }

    @Test
    fun `打分双方都先走归一化（空白与全角不影响）`() {
        // 「火 狗」归一化去空白 → 与「火狗」相等 → 1000 + 2
        assertEquals(1002, SearchCore.nameSimilarity("火 狗", "火狗"))
        // 「骨龙」包含关系不受全角括号等标点影响（标点保留、只去空白/零宽）
        assertEquals(1002, SearchCore.nameSimilarity("寂灭骨龙", "骨龙 "))
    }

    // ───────────────────── 4. 建议排序 / 阈值 / limit ─────────────────────

    @Test
    fun `建议过滤低于阈值 34 的候选`() {
        // 33 < 34：不构成建议
        assertEquals(SUGGEST_MIN_SCORE, 34)
        assertTrue(SearchCore.suggestNames(listOf("火龙"), "火狗").isEmpty())
        // 50 ≥ 34：入选
        assertEquals(listOf("音速犬"), SearchCore.suggestNames(listOf("音速犬"), "音速狗"))
    }

    @Test
    fun `建议分数降序且同分按名称升序`() {
        // 「寂灭骨龙」「大头骨龙」均包含「骨龙」→ 同分 1002；同分按名称升序（UTF-16 码元序）
        val suggestions = SearchCore.suggestNames(
            listOf("寂灭骨龙", "大头骨龙"),
            "骨龙",
        )
        assertEquals(listOf("大头骨龙", "寂灭骨龙"), suggestions)
        // 包含关系（1002）优先于 Jaccard（50）
        val mixed = SearchCore.suggestNames(listOf("音速犬", "寂灭骨龙"), "骨龙")
        assertEquals(listOf("寂灭骨龙"), mixed)
    }

    @Test
    fun `建议按 limit 截断（默认 5 条）`() {
        assertEquals(5, SUGGEST_LIMIT)
        val many = listOf("骨龙a", "骨龙b", "骨龙c", "骨龙d", "骨龙e", "骨龙f", "骨龙g")
        assertEquals(
            listOf("骨龙a", "骨龙b", "骨龙c", "骨龙d", "骨龙e"),
            SearchCore.suggestNames(many, "骨龙"),
        )
        assertEquals(
            listOf("骨龙a", "骨龙b"),
            SearchCore.suggestNames(many, "骨龙", limit = 2),
        )
    }

    @Test
    fun `建议候选去重且空名跳过`() {
        val suggestions = SearchCore.suggestNames(listOf("骨龙", "骨龙", "", "  "), "骨龙")
        assertEquals(listOf("骨龙"), suggestions)
    }

    @Test
    fun `建议空查询返回空列表`() {
        assertTrue(SearchCore.suggestNames(listOf("骨龙"), "").isEmpty())
        assertTrue(SearchCore.suggestNames(listOf("骨龙"), "  ").isEmpty())
    }

    @Test
    fun `建议结果与输入顺序无关（排序稳定）`() {
        val a = SearchCore.suggestNames(listOf("骨龙乙", "骨龙甲"), "骨龙")
        val b = SearchCore.suggestNames(listOf("骨龙甲", "骨龙乙"), "骨龙")
        assertEquals(a, b)
        assertNotEquals(emptyList<String>(), a)
    }
}
