package com.loyshowdown.app.viewmodel

// 模块化迁移后 ProposalViewModel 已移至 feature:social
import com.loyshowdown.feature.social.viewmodel.ProposalViewModel
import com.loyshowdown.core.data.repository.AuthRepository
import com.loyshowdown.core.data.repository.PetRepository

import androidx.arch.core.executor.testing.InstantTaskExecutorRule
import androidx.lifecycle.SavedStateHandle
import io.mockk.mockk
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.test.StandardTestDispatcher
import kotlinx.coroutines.test.resetMain
import kotlinx.coroutines.test.setMain
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotEquals
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Rule
import org.junit.Test

/**
 * ProposalViewModel 单元测试（2026-09-20 按新契约重写）。
 *
 * **旧套件退役说明**：原断言针对「简单内容提案」的旧设计
 * （`ProposalType` / `setSubmitType` / `setTargetPet` / `setTitle` / `setContent` /
 * `loadProposals` / `loadTimeline` / `timelineItems` 等已随「结构化字段变更提案
 * （对齐服务端 DataProposalRecord）+ SavedStateHandle 路由参数」重构移除，无 1:1 对应物）。
 * 新套件验证：目标类型/状态枚举解析契约、目标字段映射、SavedStateHandle 路由参数恢复、
 * 理由编辑表单流。
 *
 * ✅ 符合 L2-004（核心逻辑可脱离平台独立单测）
 */
@OptIn(ExperimentalCoroutinesApi::class)
class ProposalViewModelTest {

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

    private fun viewModelWith(handle: SavedStateHandle = SavedStateHandle(emptyMap())) =
        ProposalViewModel(
            proposalApi = mockk(relaxed = true),
            authRepository = mockk<AuthRepository>(relaxed = true),
            petRepository = mockk<PetRepository>(relaxed = true),
            savedStateHandle = handle,
        )

    // ── 枚举解析契约（服务端存储值 → 枚举，未知值兜底） ──

    @Test
    fun `ProposalTargetType parse - known and unknown values`() {
        assertEquals(
            ProposalViewModel.ProposalTargetType.PET_FORM,
            ProposalViewModel.ProposalTargetType.parse("pet_form"),
        )
        assertEquals(
            ProposalViewModel.ProposalTargetType.PET_FORM_SKILL,
            ProposalViewModel.ProposalTargetType.parse("pet_form_skill"),
        )
        assertEquals(
            "未知值兜底 SKILL",
            ProposalViewModel.ProposalTargetType.SKILL,
            ProposalViewModel.ProposalTargetType.parse("whatever"),
        )
        assertEquals(
            "null 兜底 SKILL",
            ProposalViewModel.ProposalTargetType.SKILL,
            ProposalViewModel.ProposalTargetType.parse(null),
        )
    }

    @Test
    fun `ProposalStatus parse - known and unknown values`() {
        assertEquals(
            ProposalViewModel.ProposalStatus.APPROVED,
            ProposalViewModel.ProposalStatus.parse("approved"),
        )
        assertEquals(
            ProposalViewModel.ProposalStatus.WITHDRAWN,
            ProposalViewModel.ProposalStatus.parse("withdrawn"),
        )
        assertEquals(
            "未知值兜底 PENDING",
            ProposalViewModel.ProposalStatus.PENDING,
            ProposalViewModel.ProposalStatus.parse("meh"),
        )
    }

    // ── 目标字段映射（纯函数） ──

    @Test
    fun `fieldKeysFor - all target types expose non-empty field keys`() {
        val viewModel = viewModelWith()
        assertFalse(viewModel.fieldKeysFor(ProposalViewModel.ProposalTargetType.SKILL).isEmpty())
        assertFalse(viewModel.fieldKeysFor(ProposalViewModel.ProposalTargetType.PET_FORM).isEmpty())
        assertFalse(
            viewModel.fieldKeysFor(ProposalViewModel.ProposalTargetType.PET_FORM_SKILL).isEmpty(),
        )
    }

    // ── SavedStateHandle 路由参数恢复（SkillDetailScreen 反馈入口带参） ──

    @Test
    fun `init - restores submit target from saved state handle`() {
        val handle = SavedStateHandle(
            mapOf(
                "targetType" to "pet_form",
                "targetId" to "pet_form_uid_1",
                "targetName" to "卡瓦重",
                "packFamilyId" to "family_x",
                "packVersion" to "2.0.20",
            ),
        )
        val viewModel = viewModelWith(handle)

        val form = viewModel.uiState.value.submitForm
        assertEquals(ProposalViewModel.ProposalTargetType.PET_FORM, form.targetType)
        assertEquals("pet_form_uid_1", form.targetId)
        assertEquals("卡瓦重", form.targetName)
        assertEquals("family_x", form.packFamilyId)
        assertEquals("2.0.20", form.packVersion)
        assertTrue("包信息齐备则提交可用", form.packReady)
    }

    @Test
    fun `init - missing pack args fall back to server config defaults`() {
        val viewModel = viewModelWith()

        val form = viewModel.uiState.value.submitForm
        assertEquals(ProposalViewModel.ProposalTargetType.SKILL, form.targetType)
        assertEquals("", form.targetId)
        assertFalse("缺路由包信息时 packFamilyId/packVersion 仍为默认，packReady 保持 true", !form.packReady)
        assertNotEquals("", form.packFamilyId)
    }

    // ── 表单编辑流 ──

    @Test
    fun `setReason - updates draft reason`() {
        val viewModel = viewModelWith()
        assertEquals("", viewModel.uiState.value.submitForm.reason)

        viewModel.setReason("数值与线上一致，建议修正")
        assertEquals("数值与线上一致，建议修正", viewModel.uiState.value.submitForm.reason)
    }

    @Test
    fun `initial ui state - proposals empty and not loading`() {
        val viewModel = viewModelWith()
        val state = viewModel.uiState.value
        assertTrue(state.proposals.isEmpty())
        assertFalse(state.isLoading)
    }
}
