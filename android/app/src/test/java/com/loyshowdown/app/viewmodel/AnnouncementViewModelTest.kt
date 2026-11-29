package com.loyshowdown.app.viewmodel

// 模块化迁移后 AnnouncementViewModel 已移至 feature:message
import com.loyshowdown.feature.message.viewmodel.AnnouncementViewModel
import com.loyshowdown.core.data.api.AnnouncementApi

import androidx.arch.core.executor.testing.InstantTaskExecutorRule
import com.google.gson.JsonParser
import io.mockk.coEvery
import io.mockk.mockk
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.test.StandardTestDispatcher
import kotlinx.coroutines.test.resetMain
import kotlinx.coroutines.test.runTest
import kotlinx.coroutines.test.setMain
import okhttp3.MediaType.Companion.toMediaType
import okhttp3.ResponseBody.Companion.toResponseBody
import org.junit.After
import org.junit.Before
import org.junit.Rule
import org.junit.Test
import retrofit2.Response
import java.io.IOException

/**
 * AnnouncementViewModel 单元测试（2026-09-20 按新契约重写）。
 *
 * **旧套件退役说明**：原断言针对「无参构造 + 内置演示数据」的旧设计
 * （`item.date` / `item.preview` / `item.isExpanded` 等成员已随 2026-08-31 服务端契约
 * 对齐重构移除；展开态现为 `UiState.expandedIds: Set<String>`，公告改为 API 拉取）。
 * 旧断言无 1:1 对应物，按新契约重写为：API 桩 → 加载落列表 / 结构完整 / 展开切换 / 失败呈现 / 初始态。
 *
 * 2026-10-27 B1：id 契约修正为服务端 UUID String（原 `toInt()` 失败兜底 0 → LazyColumn
 * 重复 key 必崩），样例 id 改用 UUID 形态，并补「多条 UUID id 互异」回归。
 *
 * ✅ 符合 L2-004（核心逻辑可脱离平台独立单测）
 */
@OptIn(ExperimentalCoroutinesApi::class)
class AnnouncementViewModelTest {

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

    /** 服务端 GET /api/announcements 的裸数组响应（字段对齐 AnnouncementRecord.fromJson；id = 生产 UUID 形态）。 */
    private fun successResponse(): Response<com.google.gson.JsonArray> {
        val body =
            """[
                {"id":"d14e9055-1111-4a2b-9c3d-0a1b2c3d4e5f","title":"v1.2.0 更新","content":"新版本发布",
                 "category":"update","is_important":false,"created_at":"2026-09-01T10:00:00.000Z"},
                {"id":"f6g7h8i9-2222-4b3c-8d4e-1b2c3d4e5f6a","title":"维护公告","content":"例行维护",
                 "category":"info","is_important":true,"created_at":"2026-09-02T10:00:00.000Z"}
            ]"""
        return Response.success(
            JsonParser.parseString(body).asJsonArray,
        )
    }

    @Test
    fun `initial state - isLoading true`() {
        val viewModel = AnnouncementViewModel(mockk(relaxed = true))
        // 构造即触发 init.loadAnnouncements（挂起在未运行的 scheduler 上），
        // 首帧 isLoading=true 尚未被清除
        assert(viewModel.uiState.value.isLoading)
    }

    @Test
    fun `loadAnnouncements - populates list from api`() = runTest {
        val api = mockk<AnnouncementApi>()
        coEvery { api.getAnnouncements(any(), any()) } returns successResponse()
        val viewModel = AnnouncementViewModel(api)
        testDispatcher.scheduler.advanceUntilIdle()

        val items = viewModel.uiState.value.announcements
        assert(items.isNotEmpty()) { "API 返回数据应落入列表" }
        assert(items.size == 2)
        assert(!viewModel.uiState.value.isLoading)
        assert(viewModel.uiState.value.error == null)
    }

    @Test
    fun `loadAnnouncements - items have correct structure`() = runTest {
        val api = mockk<AnnouncementApi>()
        coEvery { api.getAnnouncements(any(), any()) } returns successResponse()
        val viewModel = AnnouncementViewModel(api)
        testDispatcher.scheduler.advanceUntilIdle()

        val items = viewModel.uiState.value.announcements
        assert(items.isNotEmpty())
        items.forEach { item ->
            assert(item.id.isNotEmpty()) { "id 应保留服务端原值（UUID 字符串，禁止兜底成统一值）" }
            assert(item.title.isNotEmpty()) { "title 不应为空" }
            assert(item.content.isNotEmpty()) { "content 不应为空" }
            assert(item.publishedAt != null) { "created_at 应映射到 publishedAt" }
        }
    }

    @Test
    fun `loadAnnouncements - multiple uuid ids stay distinct (LazyColumn key regression)`() = runTest {
        val api = mockk<AnnouncementApi>()
        coEvery { api.getAnnouncements(any(), any()) } returns successResponse()
        val viewModel = AnnouncementViewModel(api)
        testDispatcher.scheduler.advanceUntilIdle()

        // 生产事故回归：服务端 id 为 UUID，旧解析 toInt() 失败把所有 id 兜底成 0，
        // LazyColumn key={it.id} 重复 → IllegalArgumentException 必崩（生产 18 条公告）。
        val ids = viewModel.uiState.value.announcements.map { it.id }
        assert(ids.size >= 2) { "样例应含多条公告" }
        assert(ids.toSet().size == ids.size) { "多条公告的 id 必须互异（否则 LazyColumn key 冲突）" }
    }

    @Test
    fun `toggleExpand - switches expandedIds`() = runTest {
        val api = mockk<AnnouncementApi>()
        coEvery { api.getAnnouncements(any(), any()) } returns successResponse()
        val viewModel = AnnouncementViewModel(api)
        testDispatcher.scheduler.advanceUntilIdle()

        val firstId = viewModel.uiState.value.announcements.first().id
        assert(!viewModel.uiState.value.expandedIds.contains(firstId)) { "初始为收起" }

        viewModel.toggleExpand(firstId)
        assert(viewModel.uiState.value.expandedIds.contains(firstId)) { "展开后进入 expandedIds" }

        viewModel.toggleExpand(firstId)
        assert(!viewModel.uiState.value.expandedIds.contains(firstId)) { "再切一次收回" }
    }

    @Test
    fun `loadAnnouncements - api failure surfaces error`() = runTest {
        val api = mockk<AnnouncementApi>()
        coEvery { api.getAnnouncements(any(), any()) } throws IOException("offline")
        val viewModel = AnnouncementViewModel(api)
        testDispatcher.scheduler.advanceUntilIdle()

        assert(viewModel.uiState.value.error != null) { "失败应落到 error 供 UI 呈现" }
        assert(viewModel.uiState.value.announcements.isEmpty())
    }
}
