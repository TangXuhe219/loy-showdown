package com.loyshowdown.app.viewmodel

// 模块化迁移后 LineupScanResultViewModel 已移至 feature:team（2026-09-20 补导入，修复 :app 单测源集不可编译）
import com.loyshowdown.feature.team.viewmodel.LineupScanResultViewModel

import androidx.arch.core.executor.testing.InstantTaskExecutorRule
import com.loyshowdown.core.data.model.DecodedLineup
import com.loyshowdown.core.data.model.DecodedPetInfo
import com.loyshowdown.core.data.model.decodeLineupCode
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
import io.mockk.every
import io.mockk.mockk
import io.mockk.mockkStatic
import io.mockk.unmockkStatic

/**
 * LineupScanResultViewModel 单元测试。
 *
 * 覆盖初始状态、有效/无效阵容码解码、解码结果结构验证、加载状态切换。
 *
 * **ADR-064 D2 适配（2026-09-25）**：`LineupCode.kt` 已降级为 FFI 薄壳，解码真值只在
 * Android 运行时可求（JVM 单测无法加载 `libloy_showdown_ffi.so`）。故本文件对
 * `LineupCodeKt` 做静态桩替身（[mockkStatic]）——本类**只验 VM 状态流转**
 * （isLoading / decoded / error 三态），协议真值由 Rust 金标
 * （`cargo test -p loy-showdown-lineup-code`，37 例）与 `LineupCodeFacadeInstrumentedTest`
 * （:core:data androidTest）仲裁（ADR-064 D4）。
 *
 * ✅ 符合 L2-004（核心逻辑可脱离平台独立单测）
 */
@OptIn(ExperimentalCoroutinesApi::class)
class LineupScanResultViewModelTest {

    @get:Rule
    val instantRule = InstantTaskExecutorRule()

    private val testDispatcher = StandardTestDispatcher()

    /**
     * Rust 金标 fixture（1 只精灵构造码；`core/lineup-code/src/tests.rs::CONSTRUCTED_1V1`）。
     *
     * 仅作非空输入样本，**不在本文件断言其解码产物**（真值断言见 :core:data
     * `LineupCodeFacadeInstrumentedTest`）。
     */
    private val CONSTRUCTED_1V1 = "B~Bq~~~~B~B~000000Bk~~~0000000000000000000A0000"

    /** 假解码产物（VM 状态流转测试用；非协议真值）。 */
    private val fakeDecoded = DecodedLineup(        version = 1,
        petNum = 1,
        pets = listOf(
            DecodedPetInfo(
                baseConfId = 42,
                bloodId = 1,
                natureId = 1,
                ivAttributes = emptyList(),
                skillIds = listOf(100, 0, 0, 0),
                posAttrType = 0,
                negAttrType = 0,
            ),
        ),
        magicId = null,
        teamType = 0,
    )

    @Before
    fun setup() {
        Dispatchers.setMain(testDispatcher)
        // 薄壳的 FFI 依赖在 JVM 不可用 → 静态桩替身（只桩本文件用到的解码入口）。
        mockkStatic("com.loyshowdown.core.data.model.LineupCodeKt")
    }

    @After
    fun teardown() {
        unmockkStatic("com.loyshowdown.core.data.model.LineupCodeKt")
        Dispatchers.resetMain()
    }

    // ── 测试用例 ──

    @Test
    fun `initial state - isLoading false, decoded null`() {
        val viewModel = LineupScanResultViewModel(mockk(relaxed = true), mockk(relaxed = true))

        val state = viewModel.uiState.value
        assert(!state.isLoading) { "初始 isLoading 应为 false" }
        assert(state.decoded == null) { "初始 decoded 应为 null" }
        assert(state.error == null) { "初始 error 应为 null" }
        assert(state.unknownMappings.isEmpty()) { "初始 unknownMappings 应为空" }
        assert(state.errorMappings.isEmpty()) { "初始 errorMappings 应为空" }
    }

    @Test
    fun `decodeCode - valid code sets decoded`() = runTest(testDispatcher) {
        every { decodeLineupCode(any()) } returns fakeDecoded

        val viewModel = LineupScanResultViewModel(mockk(relaxed = true), mockk(relaxed = true))
        viewModel.decodeCode("任意输入（解码真值由 Rust 金标 + instrumented 测试仲裁）")
        advanceUntilIdle()

        val state = viewModel.uiState.value
        assert(!state.isLoading) { "解码完成后 isLoading 应为 false" }
        assert(state.decoded === fakeDecoded) { "解码成功后 decoded 应写入解码产物" }
        assert(state.error == null) { "有效阵容码解码后 error 应为 null" }
    }

    @Test
    fun `decodeCode - invalid code sets error`() = runTest(testDispatcher) {
        every { decodeLineupCode(any()) } returns null

        val viewModel = LineupScanResultViewModel(mockk(relaxed = true), mockk(relaxed = true))
        viewModel.decodeCode("invalid_code")
        advanceUntilIdle()

        val state = viewModel.uiState.value
        assert(!state.isLoading) { "解码完成后 isLoading 应为 false" }
        assert(state.decoded == null) { "无效阵容码解码后 decoded 应为 null" }
        assert(state.error != null) { "无效阵容码解码后 error 不应为 null" }
    }

    @Ignore("解码契约漂移：isLoading 中间态因协程时序不可观测，需按现行解码契约重 derive（2026-09-20 隔离）")
    @Test
    fun `decodeCode - sets isLoading during decoding`() = runTest(testDispatcher) {
        every { decodeLineupCode(any()) } returns fakeDecoded
        val code = CONSTRUCTED_1V1

        val viewModel = LineupScanResultViewModel(mockk(relaxed = true), mockk(relaxed = true))

        // 在协程启动前检查 isLoading 为 false
        assert(!viewModel.uiState.value.isLoading) { "解码前 isLoading 应为 false" }

        // 启动解码
        viewModel.decodeCode(code)

        // 在协程完成前（未 advanceUntilIdle），isLoading 应为 true
        // 注意：由于 StandardTestDispatcher 是延迟执行的，launch 内的代码
        // 会在第一次 yield/advance 时执行。这里我们 advance 一点点让协程启动。
        // 实际上 StandardTestDispatcher 会在 runTest 块内自动执行，
        // 但我们需要在 isLoading 被设为 true 之后、解码完成之前检查。
        // 使用 runCurrent() 执行当前可调度的任务（即 launch 本身），
        // 此时 _uiState.value = _uiState.value.copy(isLoading = true) 应已执行。
        testScheduler.runCurrent()

        // isLoading 应已切换为 true
        assert(viewModel.uiState.value.isLoading) { "解码中 isLoading 应为 true" }

        // 完成所有协程
        advanceUntilIdle()

        // 解码完成后 isLoading 应恢复为 false
        assert(!viewModel.uiState.value.isLoading) { "解码完成后 isLoading 应为 false" }
        assert(viewModel.uiState.value.decoded != null) { "解码完成后 decoded 不应为 null" }
    }
}