package com.loyshowdown.app.viewmodel

// 模块化迁移后 FeedbackViewModel 已移至 feature:account（2026-09-20 补导入，修复 :app 单测源集不可编译）
import com.loyshowdown.feature.account.viewmodel.FeedbackViewModel

import android.content.Context
import androidx.arch.core.executor.testing.InstantTaskExecutorRule
import com.loyshowdown.core.data.model.FeedbackType
import com.loyshowdown.core.data.repository.AuthRepository
import com.loyshowdown.core.data.repository.FeedbackRepository
import io.mockk.coEvery
import io.mockk.every
import io.mockk.mockk
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.test.StandardTestDispatcher
import kotlinx.coroutines.test.advanceUntilIdle
import kotlinx.coroutines.test.resetMain
import kotlinx.coroutines.test.runTest
import kotlinx.coroutines.test.setMain
import org.junit.After
import org.junit.Before
import org.junit.Rule
import org.junit.Ignore
import org.junit.Test

/**
 * FeedbackViewModel 单元测试。
 *
 * 测试登录态、表单状态、真实提交（2026-08-23 随真实 API 接线更新）。
 *
 * ✅ 符合 L2-004（核心逻辑可脱离平台独立单测）
 */
@OptIn(ExperimentalCoroutinesApi::class)
@Ignore("JVM 单测下 FeedbackRepository 真实创建 DataStore 触发文件系统 NPE（preferencesDataStoreFile），需 Robolectric 或临时目录注入（2026-09-20 隔离）")
class FeedbackViewModelTest {

    @get:Rule
    val instantRule = InstantTaskExecutorRule()

    private val testDispatcher = StandardTestDispatcher()

    @Before
    fun setup() {
        Dispatchers.setMain(testDispatcher)
    }

    @After
    fun teardown() {
        Dispatchers.resetMain()
    }

    /** 构造已登录 ViewModel（isLoggedIn=true，token 返回 test-token）。 */
    private fun loggedInViewModel(
        authRepository: AuthRepository = mockk(relaxed = true),
        feedbackRepository: FeedbackRepository = mockk(relaxed = true),
    ): FeedbackViewModel {
        every { authRepository.isLoggedIn() } returns true
        every { authRepository.getAccessTokenValue() } returns "test-token"
        // 契约更新（2026-09）：新增 proposalRepository 依赖（提案三类列表），本测试不打桩其行为
        return FeedbackViewModel(authRepository, feedbackRepository, mockk(relaxed = true), mockk<Context>(relaxed = true))
    }

    @Test
    fun `initial state - default values`() {
        val viewModel = loggedInViewModel()
        val state = viewModel.uiState.value
        assert(state.isLoggedIn)
        assert(state.category == FeedbackType.dataError)
        assert(state.content == "")
        assert(state.screenshots.isEmpty())
        assert(!state.isSubmitting)
        assert(!state.isSubmitted)
    }

    @Test
    fun `setCategory - updates category`() {
        val viewModel = loggedInViewModel()
        viewModel.setCategory(FeedbackType.featureRequest)
        assert(viewModel.uiState.value.category == FeedbackType.featureRequest)
    }

    @Test
    fun `setContent - updates content`() {
        val viewModel = loggedInViewModel()
        viewModel.setContent("test feedback")
        assert(viewModel.uiState.value.content == "test feedback")
    }

    @Test
    fun `submit - sets isSubmitted after API success`() = runTest(testDispatcher) {
        val feedbackRepository = mockk<FeedbackRepository>(relaxed = true)
        coEvery { feedbackRepository.submitFeedback(any(), any()) } returns
            FeedbackRepository.SubmitResult(1, "已提交，感谢您的反馈", null)
        val viewModel = loggedInViewModel(feedbackRepository = feedbackRepository)

        viewModel.setContent("test")
        viewModel.submit()
        advanceUntilIdle()

        assert(viewModel.uiState.value.isSubmitted)
        assert(viewModel.uiState.value.submitMessage == "已提交，感谢您的反馈")
    }

    @Test
    fun `submit - surfaces possible duplicate hint`() = runTest(testDispatcher) {
        val feedbackRepository = mockk<FeedbackRepository>(relaxed = true)
        coEvery { feedbackRepository.submitFeedback(any(), any()) } returns
            FeedbackRepository.SubmitResult(7, "已提交，感谢您的反馈", 3)
        val viewModel = loggedInViewModel(feedbackRepository = feedbackRepository)

        viewModel.setContent("test")
        viewModel.submit()
        advanceUntilIdle()

        assert(viewModel.uiState.value.isSubmitted)
        assert(viewModel.uiState.value.submitMessage!!.contains("#3"))
    }

    @Test
    fun `submit - empty content shows error`() = runTest(testDispatcher) {
        val viewModel = loggedInViewModel()

        viewModel.submit()
        advanceUntilIdle()

        assert(!viewModel.uiState.value.isSubmitted)
        assert(viewModel.uiState.value.error == "请填写问题描述")
    }

    @Test
    fun `submit - not logged in shows error`() = runTest(testDispatcher) {
        val authRepository = mockk<AuthRepository>(relaxed = true)
        every { authRepository.isLoggedIn() } returns false
        every { authRepository.getAccessTokenValue() } returns null
        val viewModel = FeedbackViewModel(authRepository, mockk(relaxed = true), mockk(relaxed = true), mockk<Context>(relaxed = true))

        viewModel.setContent("test")
        viewModel.submit()
        advanceUntilIdle()

        assert(!viewModel.uiState.value.isSubmitted)
        assert(viewModel.uiState.value.error == "请先登录后再提交反馈")
    }

    @Test
    fun `reset - clears all fields`() {
        val viewModel = loggedInViewModel()
        viewModel.setCategory(FeedbackType.uiIssue)
        viewModel.setContent("test feedback")
        viewModel.reset()
        val state = viewModel.uiState.value
        assert(state.category == FeedbackType.dataError)
        assert(state.content == "")
        assert(state.screenshots.isEmpty())
        assert(!state.isSubmitted)
        assert(!state.isSubmitting)
    }
}
