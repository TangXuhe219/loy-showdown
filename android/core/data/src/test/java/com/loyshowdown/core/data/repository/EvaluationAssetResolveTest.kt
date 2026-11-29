package com.loyshowdown.core.data.repository

import com.loyshowdown.core.data.model.EvaluationAsset
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNotEquals
import org.junit.Assert.assertNull
import org.junit.Test

/**
 * 评价「形态身份」定位 + 列表键唯一性单元测试（2026-10-31 闪退修复）。
 *
 * 背景（用户反馈）：Android「数据 → 综合评价 → 精灵综合评价」切 T2/T3 闪退。
 * 根因 = 把 `pokedex_no` 当成形态主键：
 * 1. LazyColumn 行 key 用图鉴号 → 同编号多形态重复 key →
 *    compose-ui `LayoutNodeSubcompositionsState.subcompose` 抛
 *    「Key … was already used」→ 整页闪退；
 * 2. 详情按图鉴号取首条 → 点 A 形态显示 B 形态的名称与评分。
 * 真实产物实测：T1/T2/T3 分别有 7/12/4 组共用编号（dex 236 圣代甜甜 9 条口味形态），
 * T0 的 5 条编号均唯一（故 T0 不崩）。
 *
 * 本套件锁定两条不变量：
 * 1. [EvaluationAsset.listKey]（petName|formName）在「同编号多形态」数据上唯一；
 * 2. [resolveEvaluation] 优先按形态身份命中，仅在身份缺失时才回落图鉴号首条。
 *
 * ✅ 符合 L2-004（纯函数，可脱离平台单测）
 */
class EvaluationAssetResolveTest {

    private fun asset(
        petName: String,
        formName: String = "",
        pokedexNo: Int,
        overall: Double = 60.0,
    ) = EvaluationAsset(
        petName = petName,
        formName = formName,
        pokedexNo = pokedexNo,
        isHighestStage = true,
        speedValue = 200,
        speedScore = overall,
        physicalAttackScore = overall,
        magicAttackScore = overall,
        physicalDurabilityScore = overall,
        magicDurabilityScore = overall,
    )

    /** 同图鉴号多形态（对齐真实产物：dex 236 圣代甜甜 9 条口味形态） */
    private val catalog = listOf(
        asset("圣代甜甜", "蓝莓抹茶口味", 236),
        asset("圣代甜甜", "杨桃抹茶口味", 236),
        asset("圣代甜甜", "蓝莓草莓口味", 236),
        // 同编号不同精灵名（对齐真实产物：dex 1 迪莫/圣光迪莫…）
        asset("迪莫", "", 1),
        asset("圣光迪莫", "", 1),
        // 编号唯一（T0 场景）
        asset("学院呱呱", "", 375),
    )

    // ── 列表键唯一性（闪退回归闸） ──

    @Test
    fun `listKey unique across forms sharing pokedexNo`() {
        val keys = catalog.map { it.listKey }
        assertEquals("形态身份键必须唯一（重复 key 会让 LazyColumn 闪退）", catalog.size, keys.toSet().size)
    }

    @Test
    fun `listKey distinguishes same dex different form and different pet`() {
        assertNotEquals(catalog[0].listKey, catalog[1].listKey) // 同名称不同形态
        assertNotEquals(catalog[3].listKey, catalog[4].listKey) // 同编号不同名称
    }

    @Test
    fun `pokedexNo alone is not unique - documents why it cannot be a list key`() {
        val dexKeys = catalog.map { it.pokedexNo }
        assertNotEquals("同编号多形态存在重复，图鉴号不能作列表键", catalog.size, dexKeys.toSet().size)
    }

    // ── 形态身份定位优先级 ──

    @Test
    fun `resolve exact form identity not first row of that dex`() {
        val found = resolveEvaluation(catalog, 236, "圣代甜甜", "蓝莓草莓口味")
        assertEquals("蓝莓草莓口味", found?.formName)
    }

    @Test
    fun `resolve exact pet identity when form missing`() {
        val found = resolveEvaluation(catalog, 1, "圣光迪莫", "")
        assertEquals("圣光迪莫", found?.petName)
    }

    @Test
    fun `resolve by pet when form name mismatched is rejected not fuzzy matched`() {
        // 刻意收紧（L1-019）：名称对不上时不得回落「同精灵其他形态」，
        // 否则会把别的形态评分静默当成目标形态展示
        assertNull(resolveEvaluation(catalog, 236, "圣代甜甜", "不存在的口味"))
    }

    @Test
    fun `resolve falls back to dex first row when petName blank`() {
        val found = resolveEvaluation(catalog, 236, "", "")
        assertEquals("兼容旧链接：仅图鉴号取首条", "蓝莓抹茶口味", found?.formName)
    }

    @Test
    fun `resolve does not fall back to another pet of same dex`() {
        // 给了身份但无对应形态 → 空态，绝不展示同编号其它精灵的评价
        assertNull(resolveEvaluation(catalog, 1, "不存在的精灵", ""))
    }

    @Test
    fun `resolve returns null for unknown dex`() {
        assertNull(resolveEvaluation(catalog, 99999, "无此精灵", ""))
    }

    @Test
    fun `resolve is case and whitespace sensitive - no fuzzy match`() {
        // 名称不做近似匹配（L1-019：禁止模糊匹配近似口径悄然命中错误形态）
        assertNull(resolveEvaluation(catalog, 375, "学院呱呱 ", ""))
    }
}
