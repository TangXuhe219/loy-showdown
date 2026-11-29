package com.loyshowdown.app.viewmodel

// 模块化迁移后 ArticleEditorViewModel 已移至 feature:social（2026-09-20 补导入，修复 :app 单测源集不可编译）
import com.loyshowdown.feature.social.viewmodel.ArticleEditorViewModel

import androidx.arch.core.executor.testing.InstantTaskExecutorRule
import com.google.gson.JsonArray
import com.google.gson.JsonObject
import com.loyshowdown.core.data.repository.ArticleRepository
import com.loyshowdown.core.data.repository.AuthRepository
import com.loyshowdown.core.data.repository.PetRepository
import io.mockk.coEvery
import io.mockk.every
import io.mockk.mockk
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.test.StandardTestDispatcher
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
 * ArticleEditorViewModel 单元测试。
 *
 * 测试编辑器状态管理（标题/正文/标签）、发布流程（真实 Repository 契约）、
 * 文章加载回填、重置功能。
 *
 * ✅ 符合 L2-004（核心逻辑可脱离平台独立单测）
 */
@OptIn(ExperimentalCoroutinesApi::class)
class ArticleEditorViewModelTest {

    @get:Rule
    val instantRule = InstantTaskExecutorRule()

    private val testDispatcher = StandardTestDispatcher()

    private val articleRepository = mockk<ArticleRepository>(relaxed = true)
    private val authRepository = mockk<AuthRepository>(relaxed = true)
    // 2026-10-27 解锁：ArticleEditorViewModel 构造新增 petRepository（并行会话改动），此处补 relaxed 桩。
    private val petRepository = mockk<PetRepository>(relaxed = true)

    @Before
    fun setup() {
        Dispatchers.setMain(testDispatcher)
        every { authRepository.getAccessTokenValue() } returns "test-token"
    }

    @After
    fun teardown() {
        Dispatchers.resetMain()
    }

    private fun newViewModel(): ArticleEditorViewModel =
        ArticleEditorViewModel(articleRepository, authRepository, petRepository)

    @Test
    fun `initial state - default values`() {
        val viewModel = newViewModel()
        val state = viewModel.uiState.value
        assert(state.title.isEmpty())
        assert(state.content.isEmpty())
        assert(state.tags.isEmpty())
        assert(state.tagInput.isEmpty())
        assert(!state.isSubmitting)
        assert(!state.isSubmitted)
        assert(state.error == null)
        assert(state.articleId == null)
    }

    @Test
    fun `setTitle - updates title`() {
        val viewModel = newViewModel()
        viewModel.setTitle("Test Title")
        assert(viewModel.uiState.value.title == "Test Title")
    }

    @Test
    fun `setContent - updates content`() {
        val viewModel = newViewModel()
        viewModel.setContent("Test Content")
        assert(viewModel.uiState.value.content == "Test Content")
    }

    @Test
    fun `setTagInput - updates tagInput`() {
        val viewModel = newViewModel()
        viewModel.setTagInput("tag1")
        assert(viewModel.uiState.value.tagInput == "tag1")
    }

    @Test
    fun `addTag - adds to tags list`() {
        val viewModel = newViewModel()
        viewModel.setTagInput("tag1")
        viewModel.addTag()
        assert(viewModel.uiState.value.tags.contains("tag1"))
        assert(viewModel.uiState.value.tagInput.isEmpty())
    }

    @Test
    fun `addTag - deduplicates`() {
        val viewModel = newViewModel()
        viewModel.setTagInput("tag1")
        viewModel.addTag()
        viewModel.setTagInput("tag1")
        viewModel.addTag()
        assert(viewModel.uiState.value.tags.size == 1)
    }

    @Test
    fun `removeTag - removes from tags`() {
        val viewModel = newViewModel()
        viewModel.setTagInput("tag1")
        viewModel.addTag()
        viewModel.setTagInput("tag2")
        viewModel.addTag()
        viewModel.removeTag("tag1")
        assert(viewModel.uiState.value.tags.size == 1)
        assert(!viewModel.uiState.value.tags.contains("tag1"))
    }

    @Test
    fun `publish - real submit sets isSubmitted`() = runTest(testDispatcher) {
        // 用挂起门控制请求「在途」：即时返回的桩会让协程在 runCurrent 内一跑到底，
        // 中间态 isSubmitting=true 根本观测不到（2026-09-20 修复时序脆弱断言）
        val gate = kotlinx.coroutines.CompletableDeferred<JsonObject>()
        coEvery { articleRepository.createArticle(any(), any()) } coAnswers { gate.await() }
        val viewModel = newViewModel()
        viewModel.setTitle("Test Title")
        viewModel.setContent("Test Content")
        viewModel.publish()

        runCurrent()
        assert(viewModel.uiState.value.isSubmitting) { "请求在途时应为提交中" }

        gate.complete(JsonObject())
        advanceUntilIdle()
        assert(viewModel.uiState.value.isSubmitted)
        assert(!viewModel.uiState.value.isSubmitting)
        assert(viewModel.uiState.value.successMessage == "发布成功")
    }

    @Test
    fun `publish - empty title does nothing`() {
        val viewModel = newViewModel()
        viewModel.publish()
        assert(!viewModel.uiState.value.isSubmitted)
        assert(!viewModel.uiState.value.isSubmitting)
        assert(viewModel.uiState.value.error == "标题不能为空")
    }

    @Test
    fun `publish - edit mode calls updateArticle`() = runTest(testDispatcher) {
        coEvery { articleRepository.updateArticle(any(), any(), any()) } returns JsonObject()
        val viewModel = newViewModel()
        viewModel.publish(
            title = "标题",
            summary = "摘要",
            content = "正文",
            category = 0,
            tags = "攻略",
            articleId = "article-1",
        )
        advanceUntilIdle()
        assert(viewModel.uiState.value.isSubmitted)
        assert(viewModel.uiState.value.articleId == "article-1")
    }

    @Test
    fun `loadArticle - populates fields from real detail`() = runTest(testDispatcher) {
        coEvery { articleRepository.getArticleDetail(any(), any()) } returns JsonObject().apply {
            add(
                "article",
                JsonObject().apply {
                    addProperty("title", "测试文章")
                    addProperty("summary", "摘要")
                    addProperty("category", "guide")
                    add(
                        "content_json",
                        JsonObject().apply {
                            add(
                                "ops",
                                JsonArray().apply {
                                    add(JsonObject().apply { addProperty("insert", "正文段落\n") })
                                    add(
                                        JsonObject().apply {
                                            addProperty("insert", "标题行\n")
                                            add(
                                                "attributes",
                                                JsonObject().apply { addProperty("header", 2) },
                                            )
                                        },
                                    )
                                },
                            )
                        },
                    )
                },
            )
            add("tags", JsonArray().apply { add("攻略") })
        }
        val viewModel = newViewModel()
        viewModel.loadArticle("article1")
        advanceUntilIdle()
        val state = viewModel.uiState.value
        assert(state.title == "测试文章")
        // Delta → markdown 还原：正文段落 + ## 标题行。
        assert(state.content.contains("正文段落"))
        assert(state.content.contains("## 标题行"))
        assert(state.tags.contains("攻略"))
        assert(state.articleId == "article1")
    }

    @Test
    fun `reset - clears all fields`() {
        val viewModel = newViewModel()
        viewModel.setTitle("Test Title")
        viewModel.setContent("Test Content")
        viewModel.setTagInput("tag1")
        viewModel.reset()
        val state = viewModel.uiState.value
        assert(state.title.isEmpty())
        assert(state.content.isEmpty())
        assert(state.tags.isEmpty())
        assert(state.tagInput.isEmpty())
        assert(!state.isSubmitting)
        assert(!state.isSubmitted)
        assert(state.error == null)
        assert(state.articleId == null)
    }
}
