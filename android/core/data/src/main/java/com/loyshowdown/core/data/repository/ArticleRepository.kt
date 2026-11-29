package com.loyshowdown.core.data.repository

import android.util.Log
import com.google.gson.JsonObject
import com.google.gson.JsonParser
import com.loyshowdown.core.data.api.ArticleApi
import com.loyshowdown.core.data.model.SharedLineupComment
import javax.inject.Inject
import javax.inject.Singleton
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext

/**
 * 文章仓库 —— 文章 CRUD、列表/详情、互动（点赞/点踩/分享/浏览）与评论（点赞/点踩/删除）。
 *
 * 实际实现效果（2026-08-23 对齐服务端 article_routes.dart 契约）：
 * - 所有网络请求在 Dispatchers.IO 执行；
 * - 非 2xx 响应统一抛 [ArticleException]（含服务端 message），由 ViewModel 捕获展示；
 * - 浏览/分享为「尽力而为」操作，Repository 仍返回响应体，是否静默由调用方决定。
 *
 * ✅ 符合 L1-013（网络 IO 收敛在 Repository 层）、L2-017（suspend + Dispatchers.IO）
 */
@Singleton
class ArticleRepository @Inject constructor(
    private val articleApi: ArticleApi,
) {

    /** 非 2xx 异常（B4-5：携带 HTTP 状态码供回填双态区分 404/not_found 与 failed）。 */
    class ArticleException(
        message: String,
        cause: Throwable? = null,
        val status: Int? = null,
    ) : Exception(message, cause)

    /**
     * 获取文章列表 GET /social/articles。
     *
     * @param category 分类筛选（null=全部，guide=攻略，column=专栏）
     * @param tag 标签筛选（null=不过滤）
     * @param keyword 搜索关键词（null=不搜索）
     * @param author 作者账号 ID 过滤（null=不限，用户主页「文章」Tab 用）
     * @param sortBy 排序：latest（默认）| popular
     * @param page 页码（从 1 开始）
     * @param pageSize 每页条数（默认 20）
     * @param token 认证 token（可为 null 表示游客）
     */
    suspend fun getArticles(
        category: String? = null,
        tag: String? = null,
        keyword: String? = null,
        author: String? = null,
        sortBy: String = "latest",
        page: Int = 1,
        pageSize: Int = 20,
        token: String? = null,
    ): JsonObject = withContext(Dispatchers.IO) {
        Log.d("LoyShowdown", "[ArticleRepository.getArticles] category=$category, tag=$tag, keyword=$keyword, author=$author, sortBy=$sortBy, page=$page")
        val response = articleApi.getArticles(
            sortBy = sortBy,
            category = category,
            tag = tag,
            keyword = keyword,
            author = author,
            page = page,
            pageSize = pageSize,
            token = token,
        )
        if (!response.isSuccessful) {
            throw ArticleException(parseErrorMessage(response))
        }
        response.body() ?: throw ArticleException("空响应体")
    }

    /** 获取我的文章列表 GET /social/articles/mine（含草稿，需登录）。 */
    suspend fun getMyArticles(token: String): JsonObject = withContext(Dispatchers.IO) {
        Log.d("LoyShowdown", "[ArticleRepository.getMyArticles]")
        val response = articleApi.getMyArticles(token)
        if (!response.isSuccessful) throw ArticleException(parseErrorMessage(response))
        response.body() ?: throw ArticleException("空响应体")
    }

    /**
     * 获取文章详情 GET /social/articles/{id}。
     *
     * 响应含 `article`（正文+计数+作者）、`tags`、`comments`（二级回复树）、
     * `interactions`（已登录时如 ["like"]，匿名返回空数组）。
     */
    suspend fun getArticleDetail(
        id: String,
        token: String? = null,
    ): JsonObject = withContext(Dispatchers.IO) {
        Log.d("LoyShowdown", "[ArticleRepository.getArticleDetail] id=$id")
        val response = articleApi.getArticleDetail(id, token)
        if (!response.isSuccessful) {
            // B4-5：携带状态码（404 = 不存在 → 编辑页引导返回；其余 = failed 可重试）。
            throw ArticleException(parseErrorMessage(response), status = response.code())
        }
        response.body() ?: throw ArticleException("空响应体")
    }

    /** 创建文章 POST /social/articles（body 需含 title/content_json，需登录）。 */
    suspend fun createArticle(
        body: JsonObject,
        token: String,
    ): JsonObject = withContext(Dispatchers.IO) {
        Log.d("LoyShowdown", "[ArticleRepository.createArticle]")
        val response = articleApi.createArticle(body, token)
        if (!response.isSuccessful) {
            throw ArticleException(parseErrorMessage(response))
        }
        response.body() ?: throw ArticleException("空响应体")
    }

    /** 更新文章 PUT /social/articles/{id}（需登录，仅作者）。 */
    suspend fun updateArticle(
        id: String,
        body: JsonObject,
        token: String,
    ): JsonObject = withContext(Dispatchers.IO) {
        Log.d("LoyShowdown", "[ArticleRepository.updateArticle] id=$id")
        val response = articleApi.updateArticle(id, body, token)
        if (!response.isSuccessful) {
            throw ArticleException(parseErrorMessage(response))
        }
        response.body() ?: throw ArticleException("空响应体")
    }

    /** 删除文章 DELETE /social/articles/{id}（需登录，仅作者）。 */
    suspend fun deleteArticle(
        id: String,
        token: String,
    ): JsonObject = withContext(Dispatchers.IO) {
        Log.d("LoyShowdown", "[ArticleRepository.deleteArticle] id=$id")
        val response = articleApi.deleteArticle(id, token)
        if (!response.isSuccessful) {
            throw ArticleException(parseErrorMessage(response))
        }
        response.body() ?: throw ArticleException("空响应体")
    }

    // ── 文章互动 ──

    /** 点赞 toggle POST /social/articles/{id}/like，返回是否已点赞（需登录）。 */
    suspend fun toggleArticleLike(
        articleId: String,
        token: String,
    ): Boolean = withContext(Dispatchers.IO) {
        Log.d("LoyShowdown", "[ArticleRepository.toggleArticleLike] articleId=$articleId")
        val response = articleApi.toggleArticleLike(articleId, token)
        if (!response.isSuccessful) throw ArticleException(parseErrorMessage(response))
        response.body()?.get("liked")?.takeIf { it.isJsonPrimitive }?.asBoolean ?: false
    }

    /** 点踩 toggle POST /social/articles/{id}/dislike，返回是否已点踩（需登录）。 */
    suspend fun toggleArticleDislike(
        articleId: String,
        token: String,
    ): Boolean = withContext(Dispatchers.IO) {
        Log.d("LoyShowdown", "[ArticleRepository.toggleArticleDislike] articleId=$articleId")
        val response = articleApi.toggleArticleDislike(articleId, token)
        if (!response.isSuccessful) throw ArticleException(parseErrorMessage(response))
        response.body()?.get("disliked")?.takeIf { it.isJsonPrimitive }?.asBoolean ?: false
    }

    /** 记录分享 POST /social/articles/{id}/share（幂等，需登录；调用方决定是否静默）。 */
    suspend fun recordArticleShare(
        articleId: String,
        token: String?,
    ): JsonObject = withContext(Dispatchers.IO) {
        Log.d("LoyShowdown", "[ArticleRepository.recordArticleShare] articleId=$articleId")
        if (token.isNullOrEmpty()) return@withContext JsonObject()
        val response = articleApi.recordArticleShare(articleId, token)
        if (!response.isSuccessful) {
            Log.w("LoyShowdown", "[ArticleRepository.recordArticleShare] 失败: ${parseErrorMessage(response)}")
            JsonObject()
        } else {
            response.body() ?: JsonObject()
        }
    }

    /** 记录浏览 POST /social/articles/{id}/view（匿名可调用；调用方决定是否静默）。 */
    suspend fun recordArticleView(articleId: String): JsonObject = withContext(Dispatchers.IO) {
        Log.d("LoyShowdown", "[ArticleRepository.recordArticleView] articleId=$articleId")
        val response = articleApi.recordArticleView(articleId)
        if (!response.isSuccessful) {
            Log.w("LoyShowdown", "[ArticleRepository.recordArticleView] 失败: ${parseErrorMessage(response)}")
            JsonObject()
        } else {
            response.body() ?: JsonObject()
        }
    }

    // ── 文章评论 ──

    /**
     * 文章评论列表 GET /social/articles/{id}/comments。
     * 解析复用 SharedLineupComment 模型（字段与服务端 ArticleComment JSON 同构）。
     */
    suspend fun getArticleComments(
        articleId: String,
        token: String?,
    ): List<SharedLineupComment> = withContext(Dispatchers.IO) {
        Log.d("LoyShowdown", "[ArticleRepository.getArticleComments] articleId=$articleId")
        val response = articleApi.getArticleComments(articleId, token)
        if (!response.isSuccessful) throw ArticleException(parseErrorMessage(response))
        val body = response.body() ?: throw ArticleException("空响应体")
        SharedLineupComment.parseList(body)
    }

    /**
     * 发表文章评论 POST /social/articles/{id}/comments。
     * @param parentCommentId 回复目标评论 ID（null=普通评论）
     */
    suspend fun addArticleComment(
        articleId: String,
        content: String,
        parentCommentId: String?,
        token: String,
    ): JsonObject = withContext(Dispatchers.IO) {
        Log.d("LoyShowdown", "[ArticleRepository.addArticleComment] articleId=$articleId")
        val body = mutableMapOf("content" to content)
        if (!parentCommentId.isNullOrEmpty()) body["parent_comment_id"] = parentCommentId
        val response = articleApi.addArticleComment(articleId, body, token)
        if (!response.isSuccessful) throw ArticleException(parseErrorMessage(response))
        response.body() ?: throw ArticleException("空响应体")
    }

    /** 删评论 DELETE /social/article-comments/{commentId}（软删除，需登录，仅作者）。 */
    suspend fun deleteArticleComment(
        commentId: String,
        token: String,
    ): JsonObject = withContext(Dispatchers.IO) {
        Log.d("LoyShowdown", "[ArticleRepository.deleteArticleComment] commentId=$commentId")
        val response = articleApi.deleteArticleComment(commentId, token)
        if (!response.isSuccessful) throw ArticleException(parseErrorMessage(response))
        response.body() ?: throw ArticleException("空响应体")
    }

    /**
     * 举报评论 POST /comments/report（B4-2 对齐 Web api/commentReport.ts）。
     * reason 自由文本（服务端截断入库）；响应 {reported: true}；评论不存在 404 抛错由调用方提示。
     */
    suspend fun reportComment(
        commentId: String,
        reason: String,
        token: String,
    ): JsonObject = withContext(Dispatchers.IO) {
        Log.d("LoyShowdown", "[ArticleRepository.reportComment] commentId=$commentId")
        val response = articleApi.reportComment(
            mapOf("comment_id" to commentId, "reason" to reason),
            token,
        )
        if (!response.isSuccessful) throw ArticleException(parseErrorMessage(response))
        response.body() ?: throw ArticleException("空响应体")
    }

    /** 评论点赞 toggle POST /social/article-comments/{id}/like，返回是否已点赞（需登录）。 */
    suspend fun toggleArticleCommentLike(
        commentId: String,
        token: String,
    ): Boolean = withContext(Dispatchers.IO) {
        Log.d("LoyShowdown", "[ArticleRepository.toggleArticleCommentLike] commentId=$commentId")
        val response = articleApi.toggleArticleCommentLike(commentId, token)
        if (!response.isSuccessful) throw ArticleException(parseErrorMessage(response))
        response.body()?.get("liked")?.takeIf { it.isJsonPrimitive }?.asBoolean ?: false
    }

    /** 评论点踩 toggle POST /social/article-comments/{id}/dislike，返回是否已点踩（需登录）。 */
    suspend fun toggleArticleCommentDislike(
        commentId: String,
        token: String,
    ): Boolean = withContext(Dispatchers.IO) {
        Log.d("LoyShowdown", "[ArticleRepository.toggleArticleCommentDislike] commentId=$commentId")
        val response = articleApi.toggleArticleCommentDislike(commentId, token)
        if (!response.isSuccessful) throw ArticleException(parseErrorMessage(response))
        response.body()?.get("disliked")?.takeIf { it.isJsonPrimitive }?.asBoolean ?: false
    }

    // ── 辅助 ──

    private fun parseErrorMessage(response: retrofit2.Response<*>): String {
        return try {
            val errorBody = response.errorBody()?.string().orEmpty()
            JsonParser.parseString(errorBody).asJsonObject
                .get("message")?.asString
                ?: "HTTP ${response.code()}"
        } catch (_: Exception) {
            "HTTP ${response.code()}"
        }
    }
}
