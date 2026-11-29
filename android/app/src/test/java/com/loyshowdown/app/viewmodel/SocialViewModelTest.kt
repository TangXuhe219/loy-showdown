package com.loyshowdown.app.viewmodel

import androidx.arch.core.executor.testing.InstantTaskExecutorRule
import com.loyshowdown.core.data.repository.AuthRepository
import com.loyshowdown.core.data.repository.MessageRepository
import com.loyshowdown.core.data.repository.SocialRepository
import com.loyshowdown.core.data.repository.SocialRepository.FollowListResult
import com.loyshowdown.core.data.repository.SocialRepository.FollowUserRecord
// 模块化迁移后 SocialViewModel 已移至 feature:social（本测试曾漏补导入 → :app 单测源集
// 整体无法编译，静默失效约一个月；2026-09-20 修复）
import com.loyshowdown.feature.social.viewmodel.SocialViewModel
import io.mockk.coEvery
import io.mockk.every
import io.mockk.mockk
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.test.StandardTestDispatcher
import kotlinx.coroutines.test.resetMain
import kotlinx.coroutines.test.runTest
import kotlinx.coroutines.test.setMain
import org.junit.After
import org.junit.Before
import org.junit.Rule
import org.junit.Test

/**
 * SocialViewModel 单元测试。
 *
 * 测试通讯录加载、关注/粉丝列表、关注切换、搜索查询。
 * Repository/Auth 以 mockk 打桩真实服务端 JSON（2026-08-23 接通真实服务端后）。
 *
 * ✅ 符合 L2-004（核心逻辑可脱离平台独立单测）
 */
@OptIn(ExperimentalCoroutinesApi::class)
class SocialViewModelTest {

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

    @Test
    fun `loadContacts - populates list`() = runTest {
        val viewModel = createViewModel()
        viewModel.loadContacts()
        testDispatcher.scheduler.advanceUntilIdle()
        assert(viewModel.uiState.value.contacts.isNotEmpty())
    }

    @Test
    fun `loadFollowing - populates list`() = runTest {
        val viewModel = createViewModel()
        viewModel.loadFollowing("user1")
        testDispatcher.scheduler.advanceUntilIdle()
        assert(viewModel.uiState.value.following.isNotEmpty())
    }

    @Test
    fun `loadFollowers - populates list`() = runTest {
        val viewModel = createViewModel()
        viewModel.loadFollowers("user1")
        testDispatcher.scheduler.advanceUntilIdle()
        assert(viewModel.uiState.value.followers.isNotEmpty())
    }

    @Test
    fun `toggleFollow - switches relation`() = runTest {
        val viewModel = createViewModel()
        viewModel.loadFollowing("user1")
        testDispatcher.scheduler.advanceUntilIdle()

        val firstUser = viewModel.uiState.value.following.first()
        val originalRelation = firstUser.relation

        viewModel.toggleFollow(firstUser.id)
        testDispatcher.scheduler.advanceUntilIdle()

        val updatedUser = viewModel.uiState.value.following.first()
        assert(updatedUser.relation != originalRelation)
    }

    @Test
    fun `setSearchQuery - updates query`() = runTest {
        val viewModel = createViewModel()
        viewModel.setSearchQuery("test")
        assert(viewModel.uiState.value.searchQuery == "test")
    }

    private fun createViewModel(): SocialViewModel {
        val socialRepository = mockk<SocialRepository>(relaxed = true)
        // 模块化迁移后 SocialViewModel 改由三个仓库协作（社交 / 私信 / 会话），
        // 本测试只覆盖社交关注链，私信仓库以 relaxed mock 占位（其行为不在本测试范围）
        val messageRepository = mockk<MessageRepository>(relaxed = true)
        val authRepository = mockk<AuthRepository>(relaxed = true)
        every { authRepository.getAccessTokenValue() } returns "test-token"
        every { authRepository.localSession()?.account?.id } returns "me"

        val result = FollowListResult(
            users = listOf(
                FollowUserRecord(
                    accountId = "u1",
                    username = "测试用户",
                    avatarUrl = null,
                    followedAt = "2026-08-01T10:00:00.000Z",
                    isFollowing = true,
                ),
            ),
            totalCount = 1,
        )
        coEvery { socialRepository.getFollowing(any(), any(), any(), any()) } returns result
        coEvery { socialRepository.getFollowers(any(), any(), any(), any()) } returns result

        return SocialViewModel(socialRepository, messageRepository, authRepository)
    }
}
