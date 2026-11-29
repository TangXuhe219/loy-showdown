package com.loyshowdown.app.viewmodel

// 模块化迁移后 PetVersionAdjustmentsViewModel 已移至 feature:tools
import com.loyshowdown.feature.tools.viewmodel.PetVersionAdjustmentsViewModel
import com.loyshowdown.core.data.api.VersionAdjustmentApi

import androidx.arch.core.executor.testing.InstantTaskExecutorRule
import com.google.gson.JsonArray
import com.google.gson.JsonParser
import io.mockk.coEvery
import io.mockk.mockk
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.test.StandardTestDispatcher
import kotlinx.coroutines.test.advanceUntilIdle
import kotlinx.coroutines.test.resetMain
import kotlinx.coroutines.test.runTest
import kotlinx.coroutines.test.setMain
import okhttp3.MediaType.Companion.toMediaType
import okhttp3.ResponseBody.Companion.toResponseBody
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Rule
import org.junit.Test
import retrofit2.Response
import java.io.IOException

/**
 * PetVersionAdjustmentsViewModel 单元测试（ADR-056 按公告条目契约重写）。
 *
 * **旧套件退役说明**：原断言针对 `/api/version-adjustments` 裸数组
 * `PetAdjustmentSummary` 分组形状（该链路无写入端、表恒空，ADR-056 起废弃停用）。
 * 新套件验证：`/api/patch-notes/entries` 扁平条目 → 解析落库 / 单条字段映射 / 缓存命中
 * / 失败呈现 / 初始态。
 *
 * ✅ 符合 L2-004（核心逻辑可脱离平台独立单测）
 */
@OptIn(ExperimentalCoroutinesApi::class)
class PetVersionAdjustmentsViewModelTest {

    @get:Rule
    val instantRule = InstantTaskExecutorRule()

    private val testDispatcher = StandardTestDispatcher()

    private val api = mockk<VersionAdjustmentApi>()

    @Before
    fun setup() {
        Dispatchers.setMain(testDispatcher)
        PetVersionAdjustmentsViewModel.resetCacheForTest()
    }

    @After
    fun teardown() {
        Dispatchers.resetMain()
    }

    /** 服务端扁平条目数组（Vec<PatchEntryRow>）样例。 */
    private fun successResponse(): Response<JsonArray> {
        val body = """
            [
              {"id":"e1","note_id":"n1","version":"2026.09","effective_date":"2026-09-17",
               "entry_type":"stat","pet_uid":"uid1","pet_name":"音速犬","form_name":"",
               "skill_name":"","trait_name":"","field":"attack","old_value":"128",
               "new_value":"116","content":"物攻 128→116","direction":"nerf",
               "direction_source":"auto","source_text":"物攻128→116","review_status":"visible",
               "sort_order":0,"created_at":"2026-09-21T00:00:00+00:00"},
              {"id":"e2","note_id":"n1","version":"2026.09","effective_date":"2026-09-17",
               "entry_type":"learnset","pet_uid":"","pet_name":"鸭吉吉","form_name":"蓬松的样子",
               "skill_name":"加固","trait_name":"","field":"","old_value":"","new_value":"",
               "content":"新增「加固」学习面","direction":"new","direction_source":"auto",
               "source_text":"新增「加固」学习面：鸭吉吉（蓬松的样子）","review_status":"visible",
               "sort_order":1,"created_at":"2026-09-21T00:00:00+00:00"}
            ]
        """.toResponseBody("application/json".toMediaType())
        return Response.success(JsonParser.parseString(body.string()).asJsonArray)
    }

    @Test
    fun `initial state - isLoading true`() {
        coEvery { api.getPatchEntries() } returns successResponse()
        // init.loadEntries 挂起在未运行的 scheduler 上，首帧 isLoading=true
        val viewModel = PetVersionAdjustmentsViewModel(api)
        assertTrue(viewModel.uiState.value.isLoading)
    }

    @Test
    fun `loadEntries - parses flat entries`() = runTest(testDispatcher) {
        coEvery { api.getPatchEntries() } returns successResponse()
        val viewModel = PetVersionAdjustmentsViewModel(api)
        advanceUntilIdle()

        val state = viewModel.uiState.value
        assertTrue(state.isLoading.not())
        assertEquals("两条公告条目都应落库", 2, state.entries.size)

        val first = state.entries.first()
        assertEquals("stat", first.entryType)
        assertEquals("音速犬", first.petName)
        assertEquals("attack", first.field)
        assertEquals("128", first.oldValue)
        assertEquals("116", first.newValue)
        assertEquals("nerf", first.direction)

        val second = state.entries[1]
        assertEquals("learnset", second.entryType)
        assertEquals("蓬松的样子", second.formName)
        assertEquals("加固", second.skillName)
        assertEquals("new", second.direction)
    }

    @Test
    fun `loadEntries - cache hit keeps entries on http failure`() = runTest(testDispatcher) {
        coEvery { api.getPatchEntries() } returns successResponse()
        val first = PetVersionAdjustmentsViewModel(api)
        advanceUntilIdle()
        assertEquals(2, first.uiState.value.entries.size)

        // 第二个实例：缓存命中先回填；随后的网络失败静默保留旧数据。
        coEvery { api.getPatchEntries() } returns Response.error(
            500,
            "{\"message\":\"boom\"}".toResponseBody("application/json".toMediaType()),
        )
        val second = PetVersionAdjustmentsViewModel(api)
        advanceUntilIdle()

        val state = second.uiState.value
        assertTrue(state.isLoading.not())
        assertTrue("缓存命中时失败不应清空数据", state.error == null)
        assertEquals(2, state.entries.size)
    }

    @Test
    fun `loadEntries - http failure surfaces error when no cache`() = runTest(testDispatcher) {
        coEvery { api.getPatchEntries() } returns Response.error(
            500,
            "{\"message\":\"boom\"}".toResponseBody("application/json".toMediaType()),
        )
        val viewModel = PetVersionAdjustmentsViewModel(api)
        advanceUntilIdle()

        val state = viewModel.uiState.value
        assertTrue(state.isLoading.not())
        assertNotNull("HTTP 失败应呈现错误", state.error)
        assertTrue(state.entries.isEmpty())
    }

    @Test
    fun `loadEntries - network failure surfaces error`() = runTest(testDispatcher) {
        coEvery { api.getPatchEntries() } throws IOException("offline")
        val viewModel = PetVersionAdjustmentsViewModel(api)
        advanceUntilIdle()

        val state = viewModel.uiState.value
        assertTrue(state.isLoading.not())
        assertNotNull(state.error)
        assertTrue(state.entries.isEmpty())
    }
}
