package com.loyshowdown.app.overlay

import org.junit.Assert.assertEquals
import org.junit.Test

/**
 * B27 视觉佐证选源（桌面 `assistantAutoPoller.ts:4028-4063` 同口径）。
 *
 * 用桌面实机案例作固定样本：候选 A = 折射/回旋风暴/麻痹/晒太阳，候选 B = 闪燃/火云车/晒太阳/贪婪，
 * 技能栏 OCR 读到 火云车|闪燃|晒太阳 ⇒ B 重叠 3 > A 重叠 1。
 */
class SkillFaceVisionGateTest {
    private val a = listOf("折射", "回旋风暴", "麻痹", "晒太阳")
    private val b = listOf("闪燃", "火云车", "晒太阳", "贪婪")
    private val vision = listOf("火云车", "闪燃", "晒太阳")
    private val eq: (String, String) -> Boolean = { x, y -> x == y }

    @Test
    fun `候选与 OCR 重叠更大则立即采信`() {
        assertEquals(
            SkillFaceVisionGate.Verdict.ACCEPT,
            SkillFaceVisionGate.judge(candidateNames = b, acceptedNames = a, visionNames = vision, matches = eq),
        )
    }

    @Test
    fun `候选与 OCR 重叠更小则直接否决（不是等二次确认）`() {
        assertEquals(
            SkillFaceVisionGate.Verdict.VETO,
            SkillFaceVisionGate.judge(candidateNames = a, acceptedNames = b, visionNames = vision, matches = eq),
        )
    }

    @Test
    fun `重叠相等回落抖动抑制`() {
        val c = listOf("闪燃", "火云车", "折射", "麻痹") // 与 vision 重叠 2
        val d = listOf("晒太阳", "火云车", "回旋风暴", "贪婪") // 与 vision 重叠 2
        assertEquals(
            SkillFaceVisionGate.Verdict.NONE,
            SkillFaceVisionGate.judge(candidateNames = c, acceptedNames = d, visionNames = vision, matches = eq),
        )
    }

    @Test
    fun `无 OCR 名则不裁决`() {
        assertEquals(
            SkillFaceVisionGate.Verdict.NONE,
            SkillFaceVisionGate.judge(candidateNames = b, acceptedNames = a, visionNames = emptyList(), matches = eq),
        )
    }

    @Test
    fun `名字匹配函数由调用方注入（模糊匹配不在闸里复写）`() {
        // 注入的匹配把「晒太阳」与「晒太阳（强）」视为同名；闸只做计数。
        val fuzzy: (String, String) -> Boolean = { x, y -> x.contains(y) || y.contains(x) }
        val cand = listOf("晒太阳（强）", "闪燃", "火云车", "贪婪")
        assertEquals(
            SkillFaceVisionGate.Verdict.ACCEPT,
            SkillFaceVisionGate.judge(candidateNames = cand, acceptedNames = a, visionNames = vision, matches = fuzzy),
        )
    }
}
