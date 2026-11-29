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
}
