package com.loyshowdown.app.viewmodel

// 模块化迁移后 EvaluationDetailViewModel 已移至 feature:tools
import com.loyshowdown.feature.tools.viewmodel.EvaluationDetailViewModel
import com.loyshowdown.core.data.repository.EvaluationAssetRepository

import androidx.arch.core.executor.testing.InstantTaskExecutorRule
import com.loyshowdown.core.data.model.EvaluationAsset
import io.mockk.coEvery
import io.mockk.mockk
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.test.StandardTestDispatcher
import kotlinx.coroutines.test.advanceUntilIdle
import kotlinx.coroutines.test.resetMain
import kotlinx.coroutines.test.runTest
import kotlinx.coroutines.test.setMain
import org.junit.After
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Rule
import org.junit.Test

/**
 * EvaluationDetailViewModel 单元测试（2026-09-20 按新契约重写）。
 *
 * **旧套件退役说明**：原断言针对本地演示数据的具体评分字段
 * （`tierRank` / `overallRating` / `strengths` / `weaknesses` / `recommendedNature` /
 * `recommendedAbility` 及六维单值等），且以 String 传 pokedexNo。数据源迁移到
 * `EvaluationAssetRepository`（assets/data/evaluation_results.json 按 pokedexNo 匹配）后，
 * 旧成员无 1:1 对应物；本套件验证加载管线三态（找到 / 未找到 / 失败）。
 *
 * ✅ 符合 L2-004（核心逻辑可脱离平台独立单测）
 */
@OptIn(ExperimentalCoroutinesApi::class)
class EvaluationDetailViewModelTest {

    @get:Rule
    val instantRule = InstantTaskExecutorRule()

    private val testDispatcher = StandardTestDispatcher()

    private val repository = mockk<EvaluationAssetRepository>()

    @Before
    fun setup() {
        Dispatchers.setMain(testDispatcher)
    }

    @After
    fun teardown() {
        Dispatchers.resetMain()
    }

    @Test
    fun `initial state - isLoading true`() {
        val viewModel = EvaluationDetailViewModel(repository)
        // loadEvaluation 由页面触发，构造后首帧保持默认 isLoading=true
        assertTrue(viewModel.uiState.value.isLoading)
    }

    @Test
    fun `loadEvaluation - found populates evaluation`() = runTest(testDispatcher) {
        // EvaluationAsset 为数据类，字段断言由数据层测试负责；此处以 relaxed mock 验证管线
        val asset = mockk<EvaluationAsset>(relaxed = true)
        coEvery { repository.findByFormIdentity(706, "测试精灵", "形态甲") } returns asset

        val viewModel = EvaluationDetailViewModel(repository)
        viewModel.loadEvaluation(706, "测试精灵", "形态甲")
        advanceUntilIdle()

        val state = viewModel.uiState.value
        assertFalse(state.isLoading)
        assertNotNull("命中应填入 evaluation", state.evaluation)
        assertNull(state.error)
    }

    @Test
    fun `loadEvaluation - passes form identity not just pokedexNo`() = runTest(testDispatcher) {
        // 图鉴号非唯一：多形态共用同一编号，必须把 pet/form 透传到数据层（2026-10-31 修复）
        val asset = mockk<EvaluationAsset>(relaxed = true)
        coEvery { repository.findByFormIdentity(236, "圣代甜甜", "蓝莓草莓口味") } returns asset

        val viewModel = EvaluationDetailViewModel(repository)
        viewModel.loadEvaluation(236, "圣代甜甜", "蓝莓草莓口味")
        advanceUntilIdle()

        assertNotNull(viewModel.uiState.value.evaluation)
        io.mockk.coVerify(exactly = 1) {
            repository.findByFormIdentity(236, "圣代甜甜", "蓝莓草莓口味")
        }
    }

    @Test
    fun `loadEvaluation - not found clears evaluation without error`() = runTest(testDispatcher) {
        coEvery { repository.findByFormIdentity(any(), any(), any()) } returns null

        val viewModel = EvaluationDetailViewModel(repository)
        viewModel.loadEvaluation(99999, "无此精灵", "")
        advanceUntilIdle()

        val state = viewModel.uiState.value
        assertFalse(state.isLoading)
        assertNull("未命中为空态而非错误", state.evaluation)
        assertNull(state.error)
    }

    @Test
    fun `loadEvaluation - failure surfaces error`() = runTest(testDispatcher) {
        coEvery { repository.findByFormIdentity(any(), any(), any()) } throws RuntimeException("asset missing")

        val viewModel = EvaluationDetailViewModel(repository)
        viewModel.loadEvaluation(706, "测试精灵", "")
        advanceUntilIdle()

        val state = viewModel.uiState.value
        assertFalse(state.isLoading)
        assertNull(state.evaluation)
        assertNotNull("异常信息应落到 error", state.error)
    }
}
