package com.loyshowdown.core.data.api

import com.google.gson.JsonArray
import com.google.gson.JsonObject
import retrofit2.Response
import retrofit2.http.*

/**
 * 文章 API（对齐 Flutter article_api_client + 服务端 article_routes.dart）。
 *
 * 路由前缀：服务端将 ArticleRoutes 挂载到 `/social/articles`（Retrofit baseUrl 为根域名，
 * 因此所有路径显式带 `social/` 前缀，与 [SocialApi] 同风格）。
 *
 * 鉴权分级（2026-07-27 服务端修订）：
 * - 列表/详情/浏览记录：optionalAuth（匿名可读/可记浏览）
 * - 评论/点赞/点踩/分享/创建/编辑/删除/我的文章：requireAuth
 *
 * 契约字段：
 * - 列表查询参数：sort_by（latest|popular）、category（guide|column）、tag、keyword、author、page、page_size
 * - 创建/编辑请求体：title、summary、content_json（Quill Delta `{"ops":[...]}`）、
 *   category（枚举 guide/column）、tags（字符串数组）、is_published（bool）、cover_url（可选）
 * - 创建响应：{"article_id", "created_at", 可选 "coin_reward": {awarded, balance}}
 * - 编辑响应：{"updated_at", 可选 "coin_reward": {...}}
 *
 * ✅ 符合 L1-012（网络边界收敛在 API 层）、L1-013（前端经 Repository/API 访问服务端）
 */
interface ArticleApi {

    // ── 文章 CRUD ──

    /**
     * GET /social/articles — 文章列表（分页 + 分类/标签/搜索/作者过滤 + 排序，匿名可读）。
     *
     * @param sortBy 排序：latest（默认）| popular
     * @param category 分类过滤（null=全部，guide=攻略，column=专栏）
     * @param tag 标签过滤（null=不过滤）
     * @param keyword 搜索关键词（null=不搜索）
     * @param author 作者账号 ID 过滤（null=不限，用户主页「文章」Tab 用）
     * @param page 页码（从 1 开始）
     * @param pageSize 每页条数（默认 20，最大 100）
     */
    @GET("social/articles")
    suspend fun getArticles(
        @Query("sort_by") sortBy: String = "latest",
        @Query("category") category: String?,
        @Query("tag") tag: String?,
        @Query("keyword") keyword: String?,
        @Query("author") author: String?,
        @Query("page") page: Int = 1,
        @Query("page_size") pageSize: Int = 20,
        @Header("Authorization") token: String?,
    ): Response<JsonObject>

    /** GET /social/articles/mine — 我的文章列表（含草稿，需登录）。 */
    @GET("social/articles/mine")
    suspend fun getMyArticles(
        @Header("Authorization") token: String,
    ): Response<JsonObject>

    /**
     * POST /social/articles — 创建文章（草稿或发布，需登录）。
     *
     * 请求体：title（必填）、content_json（必填）、summary/category/tags/is_published/cover_url（可选）。
     * 发布（is_published=true）时服务端发放内容奖励，响应含 coin_reward.awarded。
     */
    @POST("social/articles")
    suspend fun createArticle(
        @Body body: JsonObject,
        @Header("Authorization") token: String,
    ): Response<JsonObject>

    /** GET /social/articles/{id} — 文章详情（正文+标签+评论树+互动状态，匿名可读）。 */
    @GET("social/articles/{id}")
    suspend fun getArticleDetail(
        @Path("id") id: String,
        @Header("Authorization") token: String?,
    ): Response<JsonObject>

    /** PUT /social/articles/{id} — 编辑文章（需登录，仅作者）。 */
    @PUT("social/articles/{id}")
    suspend fun updateArticle(
        @Path("id") id: String,
        @Body body: JsonObject,
        @Header("Authorization") token: String,
    ): Response<JsonObject>

    /** DELETE /social/articles/{id} — 删除文章（物理删除，需登录，仅作者）。 */
    @DELETE("social/articles/{id}")
    suspend fun deleteArticle(
        @Path("id") id: String,
        @Header("Authorization") token: String,
    ): Response<JsonObject>

    // ── 文章互动（点赞/点踩/分享/浏览） ──

    /** POST /social/articles/{id}/like — 点赞 toggle（已赞则取消，需登录），响应 {"liked": bool}。 */
    @POST("social/articles/{id}/like")
    suspend fun toggleArticleLike(
        @Path("id") id: String,
        @Header("Authorization") token: String,
    ): Response<JsonObject>

    /** POST /social/articles/{id}/dislike — 点踩 toggle（与点赞互斥，需登录），响应 {"disliked": bool}。 */
    @POST("social/articles/{id}/dislike")
    suspend fun toggleArticleDislike(
        @Path("id") id: String,
        @Header("Authorization") token: String,
    ): Response<JsonObject>

    /** POST /social/articles/{id}/share — 记录分享（幂等，需登录），响应 {"recorded": true}。 */
    @POST("social/articles/{id}/share")
    suspend fun recordArticleShare(
        @Path("id") id: String,
        @Header("Authorization") token: String,
    ): Response<JsonObject>

    /** POST /social/articles/{id}/view — 记录浏览（匿名可调用），响应 {"recorded": true}。 */
    @POST("social/articles/{id}/view")
    suspend fun recordArticleView(
        @Path("id") id: String,
    ): Response<JsonObject>

    // ── 文章评论 ──

    /**
     * GET /social/articles/{id}/comments — 评论列表（含二级回复树，需登录）。
     *
     * 实际实现效果（2026-08-31 契约修正）：服务端返回**裸 JSON 数组**
     * `Json<Vec<Comment>>`（对齐旧 Dart 契约），并非 `{"comments":[...]}` 包装对象。
     */
    @GET("social/articles/{id}/comments")
    suspend fun getArticleComments(
        @Path("id") id: String,
        @Header("Authorization") token: String?,
    ): Response<JsonArray>

    /** POST /social/articles/{id}/comments — 发评论（body: content + 可选 parent_comment_id，需登录）。 */
    @POST("social/articles/{id}/comments")
    suspend fun addArticleComment(
        @Path("id") id: String,
        @Body body: Map<String, String>,
        @Header("Authorization") token: String,
    ): Response<JsonObject>

    /** DELETE /social/article-comments/{commentId} — 删评论（软删除，需登录，仅作者）。 */
    @DELETE("social/article-comments/{commentId}")
    suspend fun deleteArticleComment(
        @Path("commentId") commentId: String,
        @Header("Authorization") token: String,
    ): Response<JsonObject>

    /** POST /social/article-comments/{commentId}/like — 评论点赞 toggle（需登录），响应 {"liked": bool}。 */
    @POST("social/article-comments/{commentId}/like")
    suspend fun toggleArticleCommentLike(
        @Path("commentId") commentId: String,
        @Header("Authorization") token: String,
    ): Response<JsonObject>

    /** POST /social/article-comments/{commentId}/dislike — 评论点踩 toggle（需登录），响应 {"disliked": bool}。 */
    @POST("social/article-comments/{commentId}/dislike")
    suspend fun toggleArticleCommentDislike(
        @Path("commentId") commentId: String,
        @Header("Authorization") token: String,
    ): Response<JsonObject>

    /**
     * POST /comments/report — 举报评论（B4-2 对齐 Web api/commentReport.ts）。
     * body {comment_id, reason}（reason 自由文本，服务端截断入库）；响应 {reported: true}；评论不存在 404。
     * 服务端复用 feedback 表（feedback_type='comment_report'）落库。
     */
    @POST("comments/report")
    suspend fun reportComment(
        @Body body: Map<String, String>,
        @Header("Authorization") token: String,
    ): Response<JsonObject>
}
