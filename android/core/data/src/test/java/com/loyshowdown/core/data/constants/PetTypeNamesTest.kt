package com.loyshowdown.core.data.constants

import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

/**
 * 属性中文名映射单测（ADR-430）。
 *
 * 锁三件事：
 * 1. 18 系全覆盖（与种子库 types.json 一致）；
 * 2. 搜索别名 = 中文名 + 「X系」（工具页属性查询靠它命中）；
 * 3. 未知/空属性返回 null / 空列表（不静默兜底成「普通」）。
 */
class PetTypeNamesTest {

    @Test
    fun `18 系英文键全覆盖且中文名非空`() {
        assertEquals(18, PetTypeNames.ZH.size)
        assertTrue(PetTypeNames.ZH.values.all { it.isNotBlank() })
        assertEquals("水", PetTypeNames.zhName("water"))
        assertEquals("机械", PetTypeNames.zhName("machine"))
    }

    @Test
    fun `大小写与空白不敏感`() {
        assertEquals("水", PetTypeNames.zhName(" Water "))
        assertEquals("龙", PetTypeNames.zhName("DRAGON"))
    }

    @Test
    fun `搜索别名包含中文名与 X系 口语`() {
        assertEquals(listOf("水", "水系"), PetTypeNames.searchAliases("water"))
        assertEquals(listOf("普通", "普通系"), PetTypeNames.searchAliases("normal"))
    }

    @Test
    fun `未知属性与空值不兜底`() {
        assertNull(PetTypeNames.zhName("unknown"))
        assertNull(PetTypeNames.zhName(null))
        assertNull(PetTypeNames.zhName(""))
        assertTrue(PetTypeNames.searchAliases(null).isEmpty())
        assertTrue(PetTypeNames.searchAliases("unknown").isEmpty())
    }
}
