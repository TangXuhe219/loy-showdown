package com.loyshowdown.core.data.model

import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test

/**
 * 清印记标记分类表 / 筛选依据单元测试（2026-09-13）。
 *
 * 覆盖：
 * - BASIS_BY_DIRECTION：各方向依据清单内容与顺序（技能按 id 升序在前、特性在后）。
 * - BASIS_ALL：全方向并集去重，覆盖全部条目名。
 * - 分类表 ↔ 依据清单双向自洽不变量。
 * - directionsForTrait：主特性 / 首领特性并集，未命中返回空。
 */
class MarkClearCatalogTest {

    @Test
    fun `basis by direction matches catalog`() {
        assertEquals(
            listOf("焚尽"),
            MarkClearCatalog.BASIS_BY_DIRECTION.getValue(MarkClearType.SELF),
        )
        assertEquals(
            listOf("焚毁", "翅刃", "食腐", "拟寄生", "特殊清洁场景"),
            MarkClearCatalog.BASIS_BY_DIRECTION.getValue(MarkClearType.ENEMY),
        )
        // 2026-11-05 数据包 2.0.64 换号后 **id 升序**：倾泻 7021170 < 吹散 7021190 < 焚烧烙印 7040500。
        // 与 Web `tests/mark-clear.test.ts` 同向量（该侧换号批已同步，Android 侧此前漏改——
        // 旧期望 `[倾泻, 焚烧烙印, 吹散]` 是占位 id 7999xxx 时代的顺序，L2-010 跨端漏同步）。
        assertEquals(
            listOf("倾泻", "吹散", "焚烧烙印"),
            MarkClearCatalog.BASIS_BY_DIRECTION.getValue(MarkClearType.BOTH),
        )
    }

    @Test
    fun `every direction has non empty basis`() {
        for (type in MarkClearType.entries) {
            assertTrue(
                "$type 依据不应为空（选中态必有可呈现内容）",
                MarkClearCatalog.BASIS_BY_DIRECTION.getValue(type).isNotEmpty(),
            )
        }
    }

    @Test
    fun `basis all is deduped union of every entry name`() {
        val entryNames = (MarkClearCatalog.SKILL_ENTRIES.values + MarkClearCatalog.TRAIT_ENTRIES.values)
            .map { it.name }
            .toSet()
        assertEquals("并集应恰为全部条目名（去重）", entryNames, MarkClearCatalog.BASIS_ALL.toSet())
        assertEquals(
            "并集不得有重复项",
            MarkClearCatalog.BASIS_ALL.size,
            MarkClearCatalog.BASIS_ALL.toSet().size,
        )
    }

    @Test
    fun `catalog and basis are mutually consistent`() {
        val entries = MarkClearCatalog.SKILL_ENTRIES.values + MarkClearCatalog.TRAIT_ENTRIES.values
        // 正向：条目的每个方向依据中都必须含该条目名
        for (entry in entries) {
            assertTrue("条目名不得为空", entry.name.isNotEmpty())
            assertTrue("${entry.name} 至少要有一个方向", entry.directions.isNotEmpty())
            for (direction in entry.directions) {
                assertTrue(
                    "${entry.name} 应出现在 $direction 依据中",
                    entry.name in MarkClearCatalog.BASIS_BY_DIRECTION.getValue(direction),
                )
            }
        }
        // 反向：依据中的每个名字都必须有持有该方向的条目
        for ((direction, names) in MarkClearCatalog.BASIS_BY_DIRECTION) {
            for (name in names) {
                assertTrue(
                    "$direction 依据 $name 应有对应条目",
                    entries.any { it.name == name && direction in it.directions },
                )
            }
        }
    }

    @Test
    fun `directions for trait unions main and leader trait`() {
        assertEquals(
            setOf(MarkClearType.ENEMY),
            MarkClearCatalog.directionsForTrait("特殊清洁场景", null),
        )
        assertEquals(
            setOf(MarkClearType.ENEMY),
            MarkClearCatalog.directionsForTrait(null, "特殊清洁场景"),
        )
        assertEquals(
            "同特性重复命中应去重",
            setOf(MarkClearType.ENEMY),
            MarkClearCatalog.directionsForTrait("特殊清洁场景", "特殊清洁场景"),
        )
        assertTrue(MarkClearCatalog.directionsForTrait("不存在的特性", null).isEmpty())
        assertTrue(MarkClearCatalog.directionsForTrait(null, null).isEmpty())
    }
}
