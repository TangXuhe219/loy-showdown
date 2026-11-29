package com.loyshowdown.app.viewmodel

// 模块化迁移后 ManualAnchorViewModel 已移至 feature:battle-ui
import com.loyshowdown.feature.battleui.ManualAnchorViewModel
import com.loyshowdown.core.data.model.PetForm
import com.loyshowdown.core.data.repository.PetRepository

import androidx.arch.core.executor.testing.InstantTaskExecutorRule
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
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Rule
import org.junit.Test

/**
 * ManualAnchorViewModel 单元测试（2026-09-20 按新契约重写）。
 *
 * **旧套件退役说明**：①旧断言「初始 isLoading=true」与现行设计相反
 * （`UiState.isLoading` 初值为 false，仅 loadPets 进行中为 true）；②旧套件依赖
 * relaxed mock 隐式返回的演示数据（`types.contains("火")` 中文属性名），而现行契约
 * `types` 存英文枚举名（UI 层经 Tokens.Type.zhNames 中文映射），且 getAllPets 必须
 * 显式打桩。新套件全部显式打桩，验证加载映射与筛选逻辑。
 *
 * ✅ 符合 L2-004（核心逻辑可脱离平台独立单测）
 */
@OptIn(ExperimentalCoroutinesApi::class)
class ManualAnchorViewModelTest {

    @get:Rule
    val instantRule = InstantTaskExecutorRule()

    private val testDispatcher = StandardTestDispatcher()

    // relaxed：VM init 还会调 initialize()（幂等预热），非桩调用交给 relaxed 兜底
    private val petRepository = mockk<PetRepository>(relaxed = true)

    @Before
    fun setup() {
        Dispatchers.setMain(testDispatcher)
    }

    @After
    fun teardown() {
        Dispatchers.resetMain()
    }

    private fun petForm(id: String, name: String, primary: String, secondary: String? = null): PetForm =
        mockk<PetForm>(relaxed = true).also { base ->
            every { base.id } returns id
            every { base.petName } returns name
            every { base.primaryType } returns primary
            every { base.secondaryType } returns secondary
        }

    private fun stubPets(vararg pets: PetForm) {
        coEvery { petRepository.getAllPets() } returns pets.toList()
    }

    @Test
    fun `initial state - isLoading false with empty list`() {
        stubPets()
        val viewModel = ManualAnchorViewModel(petRepository)
        // 契约：初值 isLoading=false（仅 loadPets 进行中为 true），init 已发起加载但挂起在未运行的 scheduler 上
        assertFalse(viewModel.uiState.value.isLoading)
        assertTrue(viewModel.uiState.value.allPets.isEmpty())
    }

    @Test
    fun `loadPets - populates allPets from repository`() = runTest(testDispatcher) {
        stubPets(petForm("p1", "皮皮", "fire"), petForm("p2", "水水", "water"))
        val viewModel = ManualAnchorViewModel(petRepository)
        advanceUntilIdle()

        val state = viewModel.uiState.value
        assertFalse(state.isLoading)
        assertEquals(2, state.allPets.size)
        assertEquals("filteredPets 初始与 allPets 一致", state.allPets, state.filteredPets)
    }

    @Test
    fun `loadPets - maps petName and type enums`() = runTest(testDispatcher) {
        stubPets(
            petForm("p1", "皮皮", "fire"),
            petForm("p2", "岚鸟", "wind", "ice"),
        )
        val viewModel = ManualAnchorViewModel(petRepository)
        advanceUntilIdle()

        val pets = viewModel.uiState.value.allPets
        assertEquals("p1", pets[0].id)
        assertEquals("皮皮", pets[0].name)
        // 单属性 → 单元素；双属性 → 主+副
        assertEquals(listOf("fire"), pets[0].types)
        assertEquals(listOf("wind", "ice"), pets[1].types)
    }

    @Test
    fun `loadPets - repository failure surfaces error`() = runTest(testDispatcher) {
        coEvery { petRepository.getAllPets() } throws RuntimeException("db locked")
        val viewModel = ManualAnchorViewModel(petRepository)
        advanceUntilIdle()

        val state = viewModel.uiState.value
        assertFalse(state.isLoading)
        assertEquals("db locked", state.error)
    }

    @Test
    fun `updateSearchQuery - filters by name`() = runTest(testDispatcher) {
        stubPets(petForm("p1", "皮皮", "fire"), petForm("p2", "水水", "water"))
        val viewModel = ManualAnchorViewModel(petRepository)
        advanceUntilIdle()

        viewModel.updateSearchQuery("皮")
        assertEquals(listOf("皮皮"), viewModel.uiState.value.filteredPets.map { it.name })
    }

    @Test
    fun `updateSearchQuery - empty query restores all`() = runTest(testDispatcher) {
        stubPets(petForm("p1", "皮皮", "fire"), petForm("p2", "水水", "water"))
        val viewModel = ManualAnchorViewModel(petRepository)
        advanceUntilIdle()

        viewModel.updateSearchQuery("皮")
        viewModel.updateSearchQuery("")
        assertEquals(viewModel.uiState.value.allPets, viewModel.uiState.value.filteredPets)
    }
}
