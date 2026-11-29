package com.loyshowdown.core.data.api

import com.google.gson.JsonArray
import com.google.gson.JsonObject
import retrofit2.Response
import retrofit2.http.*

/**
 * 社交 API（评论/点赞/关注 + 阵容广场，对齐 Flutter social_api_client）。
 *
 * 注意：所有 `Map<String, Any?>` 型 `@Body` 的值类型都带 `@JvmSuppressWildcards`。
 * Kotlin 的 `Map<K, out V>` 会把该泛型编译成 Java `Map<String, ?>`，Retrofit 方法校验
 * 直接抛 `IllegalArgumentException: Parameter type must not include a type variable or
 * wildcard` —— 请求根本发不出（2026-10-18 实机取证）。新增此类 @Body 时必须同样加注解。
 */
interface SocialApi {

    // ── 阵容广场（对齐 Flutter social_api_client listLineups/getLineup） ──

    /**
     * GET /social/lineups — 广场列表（分页+排序+标签过滤+搜索，支持匿名）。
     *
     * 实际实现效果（2026-08-31 契约修正）：服务端返回**裸 JSON 数组**
     * `Json<Vec<SharedLineupSummary>>`（对齐旧 Dart 契约 + Web 端 `PlazaLineupListResponse = PlazaLineup[]`），
     * 并非 `{"lineups":[...]}` 包装对象；搜索参数为 `search`（非 `keyword`）。
     */
    @GET("social/lineups")
    suspend fun listLineups(
        @Query("sort_by") sortBy: String,
        @Query("page") page: Int,
        @Query("page_size") pageSize: Int,
        @Query("tag") tag: String?,
        @Query("search") keyword: String?,
        @Header("Authorization") token: String?,
    ): Response<JsonArray>

    /** GET /social/lineups/{lineupId} — 详情（含完整快照+标签+评论+互动状态，支持匿名）。 */
    @GET("social/lineups/{lineupId}")
    suspend fun getLineup(
        @Path("lineupId") lineupId: String,
        @Header("Authorization") token: String?,
    ): Response<JsonObject>

    /**
     * GET /social/lineups/mine — 我的已发布阵容（ADR-234 AD-4 自愈对账数据源）。
     *
     * 返回**裸 JSON 数组**（服务端 `Json<Vec<SharedLineupSummary>>`）；自 2026-10-30 起
     * 每条含 `source_team_local_id`（发布幂等键 / 对账键；历史行为 null）。
     */
    @GET("social/lineups/mine")
    suspend fun listMyLineups(
        @Header("Authorization") token: String?,
    ): Response<JsonArray>

    /**
     * GET /social/lineups/{lineupId}/comments — 评论列表（支持匿名）。
     *
     * 实际实现效果（2026-08-31 契约修正）：服务端返回**裸 JSON 数组**
     * `Json<Vec<SharedLineupComment>>`（对齐旧 Dart 契约），并非 `{"comments":[...]}` 包装对象。
     */
    @GET("social/lineups/{lineupId}/comments")
    suspend fun getLineupComments(
        @Path("lineupId") lineupId: String,
        @Header("Authorization") token: String?,
    ): Response<JsonArray>

    /** POST /social/lineups/{lineupId}/comments — 发评论（需登录）。 */
    @POST("social/lineups/{lineupId}/comments")
    suspend fun postLineupComment(
        @Path("lineupId") lineupId: String,
        @Body body: Map<String, String>,
        @Header("Authorization") token: String,
    ): Response<JsonObject>

    /** POST /social/lineups/{lineupId}/like — 点赞（toggle，需登录）。 */
    @POST("social/lineups/{lineupId}/like")
    suspend fun toggleLineupLike(
        @Path("lineupId") lineupId: String,
        @Header("Authorization") token: String,
    ): Response<JsonObject>

    /** POST /social/lineups/{lineupId}/dislike — 点踩（toggle，需登录）。 */
    @POST("social/lineups/{lineupId}/dislike")
    suspend fun toggleLineupDislike(
        @Path("lineupId") lineupId: String,
        @Header("Authorization") token: String,
    ): Response<JsonObject>

    /** POST /social/lineups/{lineupId}/copy — 复制（toggle，需登录）。 */
    @POST("social/lineups/{lineupId}/copy")
    suspend fun toggleLineupCopy(
        @Path("lineupId") lineupId: String,
        @Header("Authorization") token: String,
    ): Response<JsonObject>

    /**
     * POST /social/lineups — 发布分享阵容（需登录）。
     *
     * 对齐 Rust battle-server CreateLineupRequest（core/battle-server routes/lineups.rs）：
     * `team_snapshot_json` 为 JSON **字符串**、`tags` 必填（空须发 []），缺任一字段整体 422。
     * ```json
     * {
     *   "title": "我的强力阵容",
     *   "description": "适用于...",
     *   "team_snapshot_json": "{\"members\":[{\"pet_name\":\"火羽\",...}]}",
     *   "resonance_magic_name": "烈焰风暴",
     *   "tags": ["热门"]
     * }
     * ```
     * 响应（200）：完整 SharedLineup JSON，主键字段为 **`id`**（B1 修正 2026-10-27：
     * 此前注释误写 `lineup_id`，Android 据此读取永远失败 → 本地 sharedLineupId 不回写）。
     * Auth 头注入方式与其他 POST 一致：调用方显式传 `@Header("Authorization") token`。
     */
    @POST("social/lineups")
    suspend fun publishLineup(
        @Body body: Map<String, @JvmSuppressWildcards Any?>,
        @Header("Authorization") token: String,
    ): Response<JsonObject>

    /**
     * PUT /social/lineups/{lineupId} — 编辑已发布阵容（仅作者，需登录）。
     *
     * 对齐 Rust UpdateLineupRequest（core/battle-server routes/lineups.rs update_lineup）：
     * 字段全部可选、按字段更新；`title`/`description` 逐字段过审。注意服务端 PUT 契约
     * **不含 resonance_magic_name**（无法经此更新共鸣魔法）；响应 = 更新后的完整 SharedLineup。
     */
    @PUT("social/lineups/{lineupId}")
    suspend fun updateLineup(
        @Path("lineupId") lineupId: String,
        @Body body: Map<String, @JvmSuppressWildcards Any?>,
        @Header("Authorization") token: String,
    ): Response<JsonObject>

    /**
     * DELETE /social/lineups/{lineupId} — 取消分享（软删除，作者本人，需登录）。
     *
     * 对齐 Flutter SocialApiClient.unshareLineup（服务端 lineups.rs delete_lineup）。
     */
    @DELETE("social/lineups/{lineupId}")
    suspend fun unshareLineup(
        @Path("lineupId") lineupId: String,
        @Header("Authorization") token: String,
    ): Response<JsonObject>

    /**
     * POST /social/comments/{commentId}/like — 阵容评论点赞 toggle（需登录）。
     *
     * 对齐 Flutter SocialApiClient.toggleCommentLike（comment_interactions 表）；
     * 服务端路由已注册（social_routes.dart /comments/<id>/like，2026-08-06 接线）。
     */
    @POST("social/comments/{commentId}/like")
    suspend fun toggleLineupCommentLike(
        @Path("commentId") commentId: String,
        @Header("Authorization") token: String,
    ): Response<JsonObject>

    /**
     * POST /social/users/{userId}/block — 拉黑用户（需登录）。
     *
     * 对齐 Flutter SocialNotifier.blockUser 与 battle-server social_routes.dart
     * _handleBlockUser（2026-08-23 修正：原 Android 端误用 /social/blacklist/{userId}，
     * 服务端实际注册路径为 /social/users/<id>/block）。
     */
    @POST("social/users/{userId}/block")
    suspend fun blockUser(
        @Path("userId") userId: String,
        @Header("Authorization") token: String,
    ): Response<JsonObject>

    /**
     * DELETE /social/users/{userId}/block — 取消拉黑（需登录）。
     *
     * 对齐 battle-server social_routes.dart _handleUnblockUser。
     */
    @DELETE("social/users/{userId}/block")
    suspend fun unblockUser(
        @Path("userId") userId: String,
        @Header("Authorization") token: String,
    ): Response<JsonObject>

    /**
     * GET /social/blacklist — 黑名单列表（需登录）。
     *
     * 实际实现效果（2026-08-31 契约修正）：服务端返回**裸 JSON 数组**
     * `Json<Vec<BlacklistEntry>>`（非 `{"blacklist":[...]}` 包装对象），
     * 元素字段（models/social.rs）：`blocked_account_id/username/avatar_url/reason/created_at`。
     */
    @GET("social/blacklist")
    suspend fun listBlacklist(
        @Header("Authorization") token: String,
    ): Response<JsonArray>

    /**
     * GET /social/profiles/{accountId}/following — 关注列表（分页，需登录）。
     *
     * 实际实现效果（2026-08-31 契约修正；2026-09-20 ADR-049 补头像）：响应键为 **items**（非 users），
     * 元素字段：`user_id/username/followed_at/avatar_url`（`avatar_url` 为真实头像，可空）；
     * `is_following` 服务端仍不返回；无分页字段。
     */
    @GET("social/profiles/{accountId}/following")
    suspend fun getFollowing(
        @Path("accountId") accountId: String,
        @Query("page") page: Int,
        @Query("page_size") pageSize: Int,
        @Header("Authorization") token: String,
    ): Response<JsonObject>

    /**
     * GET /social/profiles/{accountId}/followers — 粉丝列表（分页，需登录）。
     *
     * 契约同 getFollowing（键 items，元素 user_id/username/followed_at/avatar_url）。
     */
    @GET("social/profiles/{accountId}/followers")
    suspend fun getFollowers(
        @Path("accountId") accountId: String,
        @Query("page") page: Int,
        @Query("page_size") pageSize: Int,
        @Header("Authorization") token: String,
    ): Response<JsonObject>

    /**
     * POST /social/profiles/{userId}/follow — 关注用户（需登录）。
     *
     * 对齐 battle-server social_routes.dart _handleFollowUser。
     */
    @POST("social/profiles/{userId}/follow")
    suspend fun followUser(
        @Path("userId") userId: String,
        @Header("Authorization") token: String,
    ): Response<JsonObject>

    /**
     * DELETE /social/profiles/{userId}/follow — 取消关注（需登录）。
     *
     * 对齐 battle-server social_routes.dart _handleUnfollowUser。
     */
    @DELETE("social/profiles/{userId}/follow")
    suspend fun unfollowUser(
        @Path("userId") userId: String,
        @Header("Authorization") token: String,
    ): Response<JsonObject>

    /**
     * GET /social/profiles/{accountId}/lineups — 某作者的公开阵容列表。
     *
     * 对齐 Flutter fetchSharedLineupsByAuthor：他人视角，仅活跃阵容（is_active=1）。
     * 用户主页「阵容」Tab 数据源。
     * 实际实现效果（2026-08-31 契约修正）：服务端返回**裸 JSON 数组**
     * `Json<Vec<SharedLineupSummary>>`，并非 `{"lineups":[...]}` 包装对象。
     */
    @GET("social/profiles/{accountId}/lineups")
    suspend fun fetchSharedLineupsByAuthor(
        @Path("accountId") accountId: String,
        @Query("limit") limit: Int = 20,
        @Query("offset") offset: Int = 0,
        @Header("Authorization") token: String?,
    ): Response<JsonArray>

    /**
     * GET /social/pet-builds — 精灵培养投稿广场列表（分页+搜索，支持匿名）。
     *
     * 对齐 Flutter listSharedPetBuilds：keyword 为精灵名搜索（精灵详情配置 Tab 数据源）。
     * 实际实现效果（2026-08-31 契约修正）：服务端返回**裸 JSON 数组**
     * `Json<Vec<SharedPetBuildSummary>>`，并非 `{"builds":[...]}` 包装对象；
     * 搜索参数为 `search`（非 `keyword`，服务端 PetBuildListQuery 字段）。
     */
    @GET("social/pet-builds")
    suspend fun listSharedPetBuilds(
        @Query("sort_by") sortBy: String,
        @Query("page") page: Int,
        @Query("page_size") pageSize: Int,
        @Query("search") keyword: String?,
        @Query("tag") tag: String?,
        @Query("author_account_id") authorAccountId: String? = null,
        @Header("Authorization") token: String?,
    ): Response<JsonArray>

    /**
     * POST /social/pet-builds — 发布精灵培养投稿（需登录）。
     *
     * 对齐 Web social.ts createPetBuild（Rust battle-server routes/pet_builds.rs create_pet_build）。
     * 请求体字段（title 必填；description/source_build_local_id 可空）：
     * ```json
     * {
     *   "title": "固执物攻岚鸟",
     *   "description": "适用于...",
     *   "build_snapshot_json": "{...精灵培养快照 JSON 字符串...}",
     *   "tags": ["速攻"],
     *   "source_build_local_id": "pb_123"
     * }
     * ```
     * **契约要点**：`build_snapshot_json` 为 **JSON 字符串**（服务端 CreatePetBuildRequest 字段，
     * 非嵌套对象——Flutter 参考端旧契约 `build_snapshot` 对象已废弃，Android 对齐 Rust 服务端）。
     * 快照内至少需含 pet_name/types（服务端提取写库，供广场列表展示）。
     * 响应（200）：{"id": "...", "updated_at": "..."}。
     */
    @POST("social/pet-builds")
    suspend fun publishPetBuild(
        @Body body: Map<String, @JvmSuppressWildcards Any?>,
        @Header("Authorization") token: String,
    ): Response<JsonObject>

    /**
     * PUT /social/pet-builds/{buildId} — 更新已发布投稿（需登录 + 所有权）。
     *
     * 对齐 Web social.ts updatePetBuild（Rust routes/pet_builds.rs update_pet_build）。
     * 请求体字段全可选（仅传需更新的字段）；服务端逐字段更新并 version+1。
     * 响应（200）：{"id": "...", "updated_at": "..."}。
     */
    @PUT("social/pet-builds/{buildId}")
    suspend fun updatePetBuild(
        @Path("buildId") buildId: String,
        @Body body: Map<String, @JvmSuppressWildcards Any?>,
        @Header("Authorization") token: String,
    ): Response<JsonObject>

    /**
     * DELETE /social/pet-builds/{buildId} — 撤回投稿（软删除，作者本人，需登录）。
     *
     * 对齐 Web social.ts deletePetBuild（Rust routes/pet_builds.rs delete_pet_build）。
     */
    @DELETE("social/pet-builds/{buildId}")
    suspend fun deletePetBuild(
        @Path("buildId") buildId: String,
        @Header("Authorization") token: String,
    ): Response<JsonObject>

    /**
     * GET /social/pet-builds/mine — 我的投稿列表（需登录）。
     *
     * 对齐 Web social.ts listMyPetBuilds（Rust routes/pet_builds.rs list_my_pet_builds）。
     * 实际实现效果（2026-08-31 契约修正）：服务端返回**裸 JSON 数组**
     * `Json<Vec<SharedPetBuildSummary>>`（含已撤回 is_active=false 项）。
     */
    @GET("social/pet-builds/mine")
    suspend fun listMyPetBuilds(
        @Header("Authorization") token: String,
    ): Response<JsonArray>

    /**
     * GET /social/pet-builds/{buildId} — 投稿详情（含完整 build_snapshot_json + 互动计数，支持匿名）。
     *
     * 对齐 Web social.ts getPetBuild（Rust routes/pet_builds.rs get_pet_build）。
     * 实际实现效果（2026-09-01 契约确认；2026-09-20 ADR-049 作者信息回填）：服务端返回
     * SharedPetBuild **完整版**——含 build_snapshot_json（JSON **字符串**）与
     * author_name/author_avatar_url（作者信息单一取数入口）；**无** liked_by_me/disliked_by_me/
     * copied_by_me 个性化状态，互动状态由客户端基于 toggle 响应（active/count）本地维护
     * （对齐 Web PetBuildDetailPage 交互）。
     */
    @GET("social/pet-builds/{buildId}")
    suspend fun getPetBuild(
        @Path("buildId") buildId: String,
        @Header("Authorization") token: String?,
    ): Response<JsonObject>

    /**
     * GET /social/pet-builds/{buildId}/comments — 投稿评论列表（支持匿名）。
     *
     * 对齐 Web social.ts listPetBuildComments（Rust routes/pet_builds.rs list_pet_build_comments）。
     * 实际实现效果：服务端返回**裸 JSON 数组**（顶层含 replies 二级回复树），并非包装对象；
     * 评论字段含 author_name/author_avatar_url（ADR-049 起真实回填，顶层与 replies[] 同口径；
     * 缺失时客户端兜底「匿名用户」/首字占位）。
     */
    @GET("social/pet-builds/{buildId}/comments")
    suspend fun getPetBuildComments(
        @Path("buildId") buildId: String,
        @Header("Authorization") token: String?,
    ): Response<JsonArray>

    /** POST /social/pet-builds/{buildId}/comments — 发投稿评论（需登录；parent_comment_id 非空为二级回复）。 */
    @POST("social/pet-builds/{buildId}/comments")
    suspend fun postPetBuildComment(
        @Path("buildId") buildId: String,
        @Body body: Map<String, String>,
        @Header("Authorization") token: String,
    ): Response<JsonObject>

    /**
     * POST /social/pet-builds/{buildId}/like — 投稿点赞 toggle（需登录）。
     *
     * 响应（对齐 Rust toggle_interaction）：{"active": bool, "count": N}，
     * active=true 表示当前已点赞。点踩独立 toggle 互不干扰（与阵容点赞互斥 toggle 不同）。
     */
    @POST("social/pet-builds/{buildId}/like")
    suspend fun togglePetBuildLike(
        @Path("buildId") buildId: String,
        @Header("Authorization") token: String,
    ): Response<JsonObject>

    /** POST /social/pet-builds/{buildId}/dislike — 投稿点踩 toggle（需登录；响应同 like）。 */
    @POST("social/pet-builds/{buildId}/dislike")
    suspend fun togglePetBuildDislike(
        @Path("buildId") buildId: String,
        @Header("Authorization") token: String,
    ): Response<JsonObject>

    /** POST /social/pet-builds/{buildId}/copy — 记录投稿复制（幂等，需登录；copy_count+1）。 */
    @POST("social/pet-builds/{buildId}/copy")
    suspend fun recordPetBuildCopy(
        @Path("buildId") buildId: String,
        @Header("Authorization") token: String,
    ): Response<JsonObject>

    @GET("social/comments/{targetType}/{targetId}")
    suspend fun getComments(
        @Path("targetType") targetType: String,
        @Path("targetId") targetId: String,
        @Header("Authorization") token: String,
    ): Response<JsonObject>

    @POST("social/comments/{targetType}/{targetId}")
    suspend fun postComment(
        @Path("targetType") targetType: String,
        @Path("targetId") targetId: String,
        @Body body: Map<String, String>,
        @Header("Authorization") token: String,
    ): Response<JsonObject>

    // ── 图鉴评论（对齐 Flutter social_api_client dex 系列，ADR-024） ──

    /**
     * GET /social/dex/{targetType}/{targetId}/comments — 图鉴评论列表（支持匿名）。
     *
     * 实际实现效果（2026-08-31 契约修正）：服务端返回**裸 JSON 数组**
     * `Json<Vec<DexComment>>`（含二级回复树），并非 `{"comments":[...]}` 包装对象。
     */
    @GET("social/dex/{targetType}/{targetId}/comments")
    suspend fun getDexComments(
        @Path("targetType") targetType: String,
        @Path("targetId") targetId: String,
        @Header("Authorization") token: String?,
    ): Response<JsonArray>

    /** POST /social/dex/{targetType}/{targetId}/comments — 发图鉴评论（需登录，parent_comment_id 非空为二级回复）。 */
    @POST("social/dex/{targetType}/{targetId}/comments")
    suspend fun postDexComment(
        @Path("targetType") targetType: String,
        @Path("targetId") targetId: String,
        @Body body: Map<String, String>,
        @Header("Authorization") token: String,
    ): Response<JsonObject>

    /** POST /social/dex-comments/{commentId}/like — 图鉴评论点赞 toggle（需登录）。 */
    @POST("social/dex-comments/{commentId}/like")
    suspend fun toggleDexCommentLike(
        @Path("commentId") commentId: String,
        @Header("Authorization") token: String,
    ): Response<JsonObject>

    /** POST /social/dex-comments/{commentId}/dislike — 图鉴评论点踩 toggle（需登录）。 */
    @POST("social/dex-comments/{commentId}/dislike")
    suspend fun toggleDexCommentDislike(
        @Path("commentId") commentId: String,
        @Header("Authorization") token: String,
    ): Response<JsonObject>

    /** DELETE /social/dex-comments/{commentId} — 删图鉴评论（作者软删除，需登录）。 */
    @DELETE("social/dex-comments/{commentId}")
    suspend fun deleteDexComment(
        @Path("commentId") commentId: String,
        @Header("Authorization") token: String,
    ): Response<JsonObject>

    @POST("social/like/{targetType}/{targetId}")
    suspend fun toggleLike(
        @Path("targetType") targetType: String,
        @Path("targetId") targetId: String,
        @Header("Authorization") token: String,
    ): Response<JsonObject>

    @POST("social/follow/{userId}")
    suspend fun toggleFollow(
        @Path("userId") userId: String,
        @Header("Authorization") token: String,
    ): Response<JsonObject>

    @GET("social/profile/{userId}")
    suspend fun getUserProfile(
        @Path("userId") userId: String,
        @Header("Authorization") token: String?,
    ): Response<JsonObject>

    // ── 个人资料（对齐 Flutter social_api_client profile 系列，PATCH/POST /social/profiles/me） ──

    /** GET /social/profiles/me — 我的主页资料（用户名/头像/签名，需登录）。 */
    @GET("social/profiles/me")
    suspend fun getMyProfile(
        @Header("Authorization") token: String,
    ): Response<JsonObject>

    /**
     * PATCH /social/profiles/me — 更新个人资料（需登录）。
     * body: {"username"?, "signature"?, "followers_list_visible"?, "following_list_visible"?, "profile_visible"?, "is_anonymous"?}
     * 仅传需修改的字段；bio 对应服务端 signature；is_anonymous 为 DBT-PROTO-010 匿名参与开关（缺省 = 不变）。
     */
    @PATCH("social/profiles/me")
    suspend fun updateProfile(
        @Body body: Map<String, @JvmSuppressWildcards Any?>,
        @Header("Authorization") token: String,
    ): Response<JsonObject>

    /**
     * POST /social/profiles/me/avatar — 设置头像（JSON body，需登录）。
     *
     * ADR-049 AD-2 契约（服务端 `upload_avatar` 为 `Json<serde_json::Value>`，**非 multipart**）：
     * - body `{"avatar_url": "<url>"}`；传 null / 空串 = 清空头像（客户端回落首字占位）；
     * - 服务端不解析图片内容（真实 multipart 上传 / 对象存储另行立项，ADR-049 AD-6），
     *   客户端负责产出"可直接渲染的 URL"（Web 端为 256px 缩放后的 data URL，Android 同口径）；
     * - 保留 M9 Phase 2 图片同步审核闸门（命中高风险 → 422）；
     * - 响应 `{"avatar_url": "..."}`（清空时为空串）。
     */
    @POST("social/profiles/me/avatar")
    suspend fun uploadAvatar(
        @Body body: Map<String, @JvmSuppressWildcards Any?>,
        @Header("Authorization") token: String,
    ): Response<JsonObject>

    // ── 洛奕币（2026-08-25 补齐：每日登录 / 浮窗助手消耗） ──

    /**
     * POST /social/coins/daily-login — 每日首次登录领币（幂等，需登录）。
     *
     * 响应（对齐 Flutter DailyLoginCoinResult）：{"awarded","balance","already_claimed"}；
     * 当日首次 awarded=5，重复 awarded=0。
     */
    @POST("social/coins/daily-login")
    suspend fun claimDailyLoginCoins(
        @Header("Authorization") token: String,
    ): Response<JsonObject>

    /**
     * POST /social/coins/deduct — 洛奕币消耗（需登录）。
     *
     * 请求体：{"reason":"floating_assistant","reference_id": battleUid}；
     * 响应（201）：{"deducted","balance"}；余额不足：400 {"error":"insufficient_balance"}。
     */
    @POST("social/coins/deduct")
    suspend fun deductCoins(
        @Body body: Map<String, String>,
        @Header("Authorization") token: String,
    ): Response<JsonObject>

    /**
     * POST /social/matches/{roomId}/reviews — 对局后阵容点评（需登录）。
     *
     * 对齐 Flutter SocialApiClient.submitMatchReview（服务端 match_reviews.rs submit_match_review，
     * 2026-08-31 全量对齐检查表 F1 接线）。请求体：
     * ```json
     * {
     *   "reviewed_team_identity": "pet_id_1_pet_id_2...",  // 对方精灵 ID 排序拼接（必填）
     *   "reviewed_team_snapshot": "...",                   // 对方阵容 TeamSpec JSON（可省略）
     *   "is_liked": false,
     *   "rating": 5,                                       // 1-5，可省略
     *   "comment": "..."                                   // ≤200 字，可省略
     * }
     * ```
     * 服务端按 room_id 查 match_records（404 = 对局记录未同步），
     * 评论标签自动补 ["来自对战"]（客户端只读）。响应：201 空 JSON。
     */
    @POST("social/matches/{roomId}/reviews")
    suspend fun submitMatchReview(
        @Path("roomId") roomId: String,
        @Body body: Map<String, @JvmSuppressWildcards Any?>,
        @Header("Authorization") token: String,
    ): Response<JsonObject>
}