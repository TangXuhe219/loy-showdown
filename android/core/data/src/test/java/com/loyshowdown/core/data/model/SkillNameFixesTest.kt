package com.loyshowdown.core.data.model

import com.loyshowdown.core.data.constants.SkillNameFixes
import org.junit.Assert.assertEquals
import org.junit.Test

/** 2026-11-20：图鉴/旧 data pack 技能 id 错名修正（用户「振翅显示成虫蛊」回归）。 */
class SkillNameFixesTest {
    @Test
    fun `known misaligned names are corrected`() {
        assertEquals("振翅", SkillNameFixes.canonical(7130330, "虫蛊"))
        assertEquals("过山车", SkillNameFixes.canonical(7070290, "相位移动"))
        assertEquals("溶解", SkillNameFixes.canonical(7120270, "腐化"))
        assertEquals("水刃", SkillNameFixes.canonical(7200001, "大爆炸"))
    }

    @Test
    fun `true names are not overwritten`() {
        // 7130280 才是真虫蛊；7070270 才是真相位移动。
        assertEquals("虫蛊", SkillNameFixes.canonical(7130280, "虫蛊"))
        assertEquals("相位移动", SkillNameFixes.canonical(7070270, "相位移动"))
    }

    @Test
    fun `unknown id keeps fallback`() {
        assertEquals("撞击", SkillNameFixes.canonical(9999999, "撞击"))
    }

    // ── 2026-12-03（DBT-DATA-086）：旧 7999xxx → 协议 id 单向收敛 ──

    @Test
    fun `old local ids converge to protocol ids`() {
        assertEquals(7130330, SkillNameFixes.canonicalGameId(7999148)) // 振翅
        assertEquals(7070290, SkillNameFixes.canonicalGameId(7999184)) // 过山车
        assertEquals(7070250, SkillNameFixes.canonicalGameId(7999164)) // 减压阀
        assertEquals(7070280, SkillNameFixes.canonicalGameId(7999160)) // 微型斥候
        assertEquals(7120270, SkillNameFixes.canonicalGameId(7999116)) // 溶解
        assertEquals(7180160, SkillNameFixes.canonicalGameId(7999108)) // 贪婪
        assertEquals(7160380, SkillNameFixes.canonicalGameId(7999134)) // 加油
        assertEquals(7090430, SkillNameFixes.canonicalGameId(7999123)) // 冷凝
    }

    @Test
    fun `protocol unknown and zero ids stay unchanged`() {
        assertEquals(7130330, SkillNameFixes.canonicalGameId(7130330))
        assertEquals(7130280, SkillNameFixes.canonicalGameId(7130280))
        assertEquals(9999999, SkillNameFixes.canonicalGameId(9999999))
        assertEquals(0, SkillNameFixes.canonicalGameId(0))
    }

    @Test
    fun `id list converges and dedupes preserving order`() {
        assertEquals(
            listOf(7130330, 7130130),
            SkillNameFixes.canonicalGameIdList(listOf(7999148, 7130330, 7130130, 0)),
        )
        assertEquals(
            listOf(7070290, 7070280),
            SkillNameFixes.canonicalGameIdList(listOf(7999184, 7999160, 7999184)),
        )
    }

    // ── 2026-12-25：学习面合并查询 / 服务端旧键空间兼容 ──

    @Test
    fun `legacy ids and api id reverse-map from protocol id`() {
        assertEquals(listOf(7999113), SkillNameFixes.legacyGameIdsOf(7170290)) // 撞鬼
        assertEquals(listOf(7999123), SkillNameFixes.legacyGameIdsOf(7090430)) // 冷凝
        assertEquals(listOf(7999184), SkillNameFixes.legacyGameIdsOf(7070290)) // 过山车
        assertEquals(emptyList<Int>(), SkillNameFixes.legacyGameIdsOf(7130280))

        assertEquals(7999113, SkillNameFixes.legacyApiId(7170290))
        assertEquals(7999123, SkillNameFixes.legacyApiId(7090430))
        // 旧 id / 非映射 id / 0 原样返回（每日推题条目即服务端旧 id）
        assertEquals(7999113, SkillNameFixes.legacyApiId(7999113))
        assertEquals(7130280, SkillNameFixes.legacyApiId(7130280))
        assertEquals(0, SkillNameFixes.legacyApiId(0))
    }
}
