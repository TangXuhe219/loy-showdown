package com.loyshowdown.app.viewmodel

// 模块化迁移后 AccountViewModel 已移至 feature:account（2026-09-20 补导入，修复 :app 单测源集不可编译）
import com.loyshowdown.feature.account.viewmodel.AccountViewModel

import android.content.Context
import androidx.arch.core.executor.testing.InstantTaskExecutorRule
import com.google.gson.JsonObject
import com.loyshowdown.core.data.repository.AuthRepository
import com.loyshowdown.core.data.repository.SocialRepository
import io.mockk.coEvery
import io.mockk.every
import io.mockk.mockk
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.test.StandardTestDispatcher
import kotlinx.coroutines.test.advanceTimeBy
import kotlinx.coroutines.test.advanceUntilIdle
import kotlinx.coroutines.test.resetMain
import kotlinx.coroutines.test.runCurrent
import kotlinx.coroutines.test.runTest
import kotlinx.coroutines.test.setMain
import org.junit.After
import org.junit.Before
import org.junit.Rule
import org.junit.Test

/**
 * AccountViewModel 单元测试。
 *
 * 测试资料加载/更新、邮箱绑定流程、忘记密码重置流程（2026-08-23 随真实 API 接线更新）。
 *
 * ✅ 符合 L2-004（核心逻辑可脱离平台独立单测）
 */
@OptIn(ExperimentalCoroutinesApi::class)
class AccountViewModelTest {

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

    /** 构造已登录 ViewModel（getAccessTokenValue 返回 test-token，restore 返回绑定邮箱会话）。 */
    private fun loggedInViewModel(
        authRepository: AuthRepository = mockk(relaxed = true),
        socialRepository: SocialRepository = mockk(relaxed = true),
    ): AccountViewModel {
        every { authRepository.getAccessTokenValue() } returns "test-token"
        coEvery { authRepository.restore() } returns AuthRepository.Session(
            // 契约更新（2026-09）：Account 增加 avatarUrl（无默认值，须显式传）；
            // emailVerified 改为带默认值的非空 Boolean，命名传参避免位置漂移。
            account = AuthRepository.Account(
                id = "1",
                username = "trainer",
                email = "test@test.com",
                avatarUrl = null,
            ),
            player = null,
        )
        return AccountViewModel(authRepository, socialRepository, mockk<Context>(relaxed = true))
    }

    @Test
    fun `loadProfile - populates profile`() = runTest(testDispatcher) {
        val socialRepository = mockk<SocialRepository>(relaxed = true)
        coEvery { socialRepository.getMyProfile("test-token") } returns JsonObject().apply {
            addProperty("username", "洛奕训练家")
            addProperty("signature", "热爱对战")
        }
        val viewModel = loggedInViewModel(socialRepository = socialRepository)

        viewModel.loadProfile()
        advanceUntilIdle()

        assert(viewModel.uiState.value.profile.username == "洛奕训练家")
        assert(viewModel.uiState.value.profile.bio == "热爱对战")
        // 邮箱绑定状态同步：账号已绑定邮箱 → 换绑模式。
        assert(viewModel.uiState.value.emailBindState.isBound)
        assert(viewModel.uiState.value.emailBindState.currentEmail == "test@test.com")
    }

    @Test
    fun `updateProfile - updates fields`() = runTest(testDispatcher) {
        val socialRepository = mockk<SocialRepository>(relaxed = true)
        coEvery { socialRepository.getMyProfile(any()) } returns JsonObject()
        coEvery { socialRepository.updateProfile(any(), any(), any()) } returns JsonObject()
        val viewModel = loggedInViewModel(socialRepository = socialRepository)

        viewModel.loadProfile()
        advanceUntilIdle()

        viewModel.updateProfile("新用户名", "新简介")
        advanceUntilIdle()

        assert(viewModel.uiState.value.profile.username == "新用户名")
        assert(viewModel.uiState.value.profile.bio == "新简介")
    }

    @Test
    fun `sendEmailVerificationCode - starts countdown on success`() = runTest(testDispatcher) {
        val viewModel = loggedInViewModel()

        viewModel.sendEmailVerificationCode("test@test.com", "bind")
        runCurrent()

        assert(viewModel.uiState.value.emailBindState.countdown > 0)
        assert(viewModel.uiState.value.emailBindState.sendCodeError == null)
    }

    @Test
    fun `sendEmailVerificationCode - not started when send fails`() = runTest(testDispatcher) {
        val authRepository = mockk<AuthRepository>(relaxed = true)
        every { authRepository.getAccessTokenValue() } returns "test-token"
        coEvery { authRepository.sendEmailCode(any(), any(), any()) } throws
            AuthRepository.AuthException("发送失败，请稍后重试")
        val viewModel = loggedInViewModel(authRepository = authRepository)

        viewModel.sendEmailVerificationCode("test@test.com", "bind")
        runCurrent()

        assert(viewModel.uiState.value.emailBindState.countdown == 0)
        assert(viewModel.uiState.value.emailBindState.sendCodeError == "发送失败，请稍后重试")
    }

    @Test
    fun `bindEmail - sets isBound`() = runTest(testDispatcher) {
        val viewModel = loggedInViewModel()

        viewModel.bindEmail("test@test.com", "123456")
        advanceUntilIdle()

        assert(viewModel.uiState.value.emailBindState.isBound)
        assert(viewModel.uiState.value.emailBindState.bindCompleted)
    }

    @Test
    fun `sendResetCode - starts countdown`() = runTest(testDispatcher) {
        val viewModel = loggedInViewModel()

        viewModel.sendResetCode("test@test.com")
        runCurrent()

        assert(viewModel.uiState.value.forgotPasswordState.countdown > 0)
    }

    @Test
    fun `resetPassword - sets isReset`() = runTest(testDispatcher) {
        val viewModel = loggedInViewModel()

        viewModel.sendResetCode("test@test.com")
        advanceTimeBy(100)
        viewModel.resetPassword("test@test.com", "123456", "newPass")
        advanceUntilIdle()

        assert(viewModel.uiState.value.forgotPasswordState.isReset)
    }
}
