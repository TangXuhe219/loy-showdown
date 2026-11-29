package com.loyshowdown.core.data.model

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

/**
 * 数据包生效判定（ADR-330）。
 *
 * 锚定 2026-11-10 事故的两个必须成立的性质：
 * 1. **内置更新的包不被同版/旧版热更包压回去**（防降级）；
 * 2. 热更严格更新时生效（热更链路本身不能死）。
 */
class DataPackageIdentityTest {

    private fun bundled(v: String, b: String) =
        DataPackageIdentity(v, b, DataPackageIdentity.Source.BUNDLED)

    private fun hotfix(v: String, b: String) =
        DataPackageIdentity(v, b, DataPackageIdentity.Source.HOTFIX)

    @Test
    fun `热更严格更新时生效`() {
        val chosen = DataPackageIdentity.select(bundled("2.0.64", "a"), hotfix("2.0.65", "b"))
        assertEquals(DataPackageIdentity.Source.HOTFIX, chosen.source)
        assertEquals("2.0.65", chosen.packVersion)
    }

    @Test
    fun `同版本热更不生效（内置优先，避免两份同版数据并存）`() {
        val chosen = DataPackageIdentity.select(bundled("2.0.65", "a"), hotfix("2.0.65", "b"))
        assertEquals(DataPackageIdentity.Source.BUNDLED, chosen.source)
        assertEquals("a", chosen.buildId)
    }

    @Test
    fun `旧版热更不生效（防降级）`() {
        val chosen = DataPackageIdentity.select(bundled("2.0.65", "a"), hotfix("2.0.64", "b"))
        assertEquals(DataPackageIdentity.Source.BUNDLED, chosen.source)
        assertEquals("2.0.65", chosen.packVersion)
    }

    @Test
    fun `热更缺失时用内置`() {
        val chosen = DataPackageIdentity.select(bundled("2.0.65", "a"), null)
        assertEquals(DataPackageIdentity.Source.BUNDLED, chosen.source)
    }

    @Test
    fun `热更不可解析时用内置（半套数据不得生效）`() {
        val chosen = DataPackageIdentity.select(
            bundled("2.0.65", "a"),
            DataPackageIdentity.UNKNOWN,
        )
        assertEquals(DataPackageIdentity.Source.BUNDLED, chosen.source)
    }

    @Test
    fun `内置不可解析时退热更（至少还能用）`() {
        val chosen = DataPackageIdentity.select(DataPackageIdentity.UNKNOWN, hotfix("2.0.64", "b"))
        assertEquals(DataPackageIdentity.Source.HOTFIX, chosen.source)
    }

    @Test
    fun `畸形热更版本压不过正常内置包`() {
        val chosen = DataPackageIdentity.select(bundled("2.0.65", "a"), hotfix("garbage", "b"))
        assertEquals(DataPackageIdentity.Source.BUNDLED, chosen.source)
    }

    @Test
    fun `sameAs 只比两键（来源不同不影响）`() {
        assertTrue(bundled("2.0.65", "a").sameAs(hotfix("2.0.65", "a")))
        assertFalse(bundled("2.0.65", "a").sameAs(hotfix("2.0.65", "b")))
        assertFalse(bundled("2.0.65", "a").sameAs(null))
    }
}
