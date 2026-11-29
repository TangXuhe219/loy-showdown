package com.loyshowdown.core.data.repository

import android.util.Log
import com.google.gson.JsonObject
import com.google.gson.JsonParser
import com.loyshowdown.core.data.api.SocialApi
import com.loyshowdown.core.data.model.DexComment
import com.loyshowdown.core.data.model.SharedLineup
import com.loyshowdown.core.data.model.SharedLineupComment
import com.loyshowdown.core.data.model.SharedPetBuild
import com.loyshowdown.core.data.model.SharedPetBuildComment
import com.loyshowdown.core.data.model.getBooleanOr
import com.loyshowdown.core.data.model.getIntOr
import javax.inject.Inject
import javax.inject.Singleton
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext

/**
 * 组装发布/编辑阵容请求体（[SocialRepository.publishLineup] / [SocialRepository.updateLineup]
 * 共用；纯函数、无 IO / 无 Android 依赖，便于 JVM 单测）。
 *
 * 仅携带非空字段（Gson 对 Map 中 null 值会序列化为 `"key":null`，故用 if 守卫省略）。
 * `analysisJson`（B63 2026-11-28 · ADR-402）：发布时引擎分析快照（`lineup_analysis/v1`
 * 原文），**null/空白不携带**——有意不做「客户端补偿清空」：服务端仅在快照变更且未带
 * 新分析时才清旧快照，「缺字段 = 本次不动分析」与「显式清空」是两种语义。
 */
internal fun buildLineupPublishBody(
    title: String,
    teamSnapshotJson: String,
    tags: List<String>,
    description: String? = null,
    resonanceMagicName: String? = null,
    sourceTeamLocalId: String? = null,
    analysisJson: String? = null,
): Map<String, Any?> = buildMap<String, Any?> {
    put("title", title)
    // Rust CreateLineupRequest 契约：team_snapshot_json 为 JSON **字符串**、tags 为必填
    // Vec<String>（空也须发 []），缺任一字段 serde 反序列化整体失败（422）。
    // 此前发 team_snapshot 对象 + 空标签省略，对 Rust 服务端恒发布失败（2026-09-26 修复）。
    put("team_snapshot_json", teamSnapshotJson)
    put("tags", tags)
    if (!description.isNullOrBlank()) put("description", description)
    if (!resonanceMagicName.isNullOrBlank()) put("resonance_magic_name", resonanceMagicName)
    if (!sourceTeamLocalId.isNullOrBlank()) put("source_team_local_id", sourceTeamLocalId)
    if (!analysisJson.isNullOrBlank()) put("analysis_json", analysisJson)
}

/**
 * 社交仓库 —— 评论/点赞/关注/用户资料。
 *
 * 实际实现效果（2026-08-15）：
 * - 所有网络请求在 Dispatchers.IO 执行。
 * - 非 2xx 响应统一抛 [SocialException]（含服务端 message），由 ViewModel 捕获展示。
 *
 * ✅ 符合 L1-013（网络 IO 收敛在 Repository 层）、L2-017（suspend + Dispatchers.IO）
 */
@Singleton
class SocialRepository @Inject constructor(
    private val socialApi: SocialApi,
) {

    /**
     * 社交域统一业务异常。
     *
     * [errorBody] 为**原始错误体**（可空）：服务端在业务错误时会连同错误码一起下发结构化字段
     * （如余额不足的 `{"error":"insufficient_balance","balance":3}`）。此前只透传 `error` 字符串、
     * 丢弃其余字段，导致「差多少币」这一运营信号在最需要它的地方（付费转化观测）拿不到。
     * 放在**末尾**作为可选参数，既有构造点（`SocialException(msg)`）零改动。
     */
    class SocialException(
        message: String,
        cause: Throwable? = null,
        val errorBody: JsonObject? = null,
    ) : Exception(message, cause)

    /**
     * PUT 目标阵容已不存在（取消分享软删 / 服务端已删）。
     *
     * 2026-10-27：B1 引入「有 sharedLineupId 走 PUT」后，取消分享再发布的路径会 404
     *（服务端 lineup_owner 只认 is_active=1）。调用方捕获本异常后回退 POST 重新发布。
     */
    class LineupNotFoundException(lineupId: String) :
        Exception("lineup not found: $lineupId")

    companion object {
        /**
         * `analysis_json`（发布时引擎分析快照，ADR-402 / 欠账 B63）大小上限。
         * 服务端 sanitize_lineup_analysis 闸拒绝 >512KB 的载荷（整体 422）⇒ 调用方超限
         * 时应**不携带**该字段而不是硬发——发布不得因分析阻断。
         */
        const val ANALYSIS_JSON_MAX_BYTES: Int = 512 * 1024
    }

    /**
     * 获取评论列表。
     * @param targetType 目标类型（如 "article"、"team"）
     * @param targetId 目标 ID
     * @param token 认证 token（可为 null 表示游客）
     */
    suspend fun getComments(
        targetType: String,
        targetId: String,
        token: String?,
    ): JsonObject = withContext(Dispatchers.IO) {
        Log.d("LoyShowdown", "[SocialRepository.getComments] targetType=$targetType, targetId=$targetId")
        val response = socialApi.getComments(targetType, targetId, token.orEmpty())
        if (!response.isSuccessful) {
            val message = parseErrorMessage(response)
            throw SocialException(message)
        }
        response.body() ?: throw SocialException("空响应体")
    }

    /**
     * 发表评论。
     * @param targetType 目标类型
     * @param targetId 目标 ID
     * @param content 评论内容
     * @param token 认证 token
     */
    suspend fun postComment(
        targetType: String,
        targetId: String,
        content: String,
        token: String,
    ): JsonObject = withContext(Dispatchers.IO) {
        Log.d("LoyShowdown", "[SocialRepository.postComment] targetType=$targetType, targetId=$targetId")
        val body = mapOf("content" to content)
        val response = socialApi.postComment(targetType, targetId, body, token)
        if (!response.isSuccessful) {
            val message = parseErrorMessage(response)
            throw SocialException(message)
        }
        response.body() ?: throw SocialException("空响应体")
    }

    /**
     * 切换点赞状态（已赞→取消，未赞→点赞）。
     * @param targetType 目标类型
     * @param targetId 目标 ID
     * @param token 认证 token
     */
    suspend fun toggleLike(
        targetType: String,
        targetId: String,
        token: String,
    ): JsonObject = withContext(Dispatchers.IO) {
        Log.d("LoyShowdown", "[SocialRepository.toggleLike] targetType=$targetType, targetId=$targetId")
        val response = socialApi.toggleLike(targetType, targetId, token)
        if (!response.isSuccessful) {
            val message = parseErrorMessage(response)
            throw SocialException(message)
        }
        response.body() ?: throw SocialException("空响应体")
    }

    /**
     * 切换关注状态（已关注→取消，未关注→关注）。
     * @param userId 目标用户 ID
     * @param token 认证 token
     */
    suspend fun toggleFollow(
        userId: String,
        token: String,
    ): JsonObject = withContext(Dispatchers.IO) {
        Log.d("LoyShowdown", "[SocialRepository.toggleFollow] userId=$userId")
        val response = socialApi.toggleFollow(userId, token)
        if (!response.isSuccessful) {
            val message = parseErrorMessage(response)
            throw SocialException(message)
        }
        response.body() ?: throw SocialException("空响应体")
    }

    /**
     * 提交对局后阵容点评（对齐 Flutter submitMatchReviewProvider → POST /social/matches/{roomId}/reviews）。
     *
     * @param roomId 对局房间 ID（服务端按 room_id 查 match_records；404 = 对局记录未同步）
     * @param reviewedTeamIdentity 被点评阵容身份（对方精灵 ID 排序拼接，对齐 Flutter computeTeamIdentity）
     * @param isLiked 是否点赞对方阵容
     * @param rating 评分 1-5（可空）
     * @param comment 文字评论（可空，≤200 字）
     * @param token 认证 token（需登录）
     */
    suspend fun submitMatchReview(
        roomId: String,
        reviewedTeamIdentity: String,
        isLiked: Boolean,
        rating: Int?,
        comment: String?,
        token: String,
    ): JsonObject = withContext(Dispatchers.IO) {
        Log.d("LoyShowdown", "[SocialRepository.submitMatchReview] roomId=$roomId, identity=$reviewedTeamIdentity, liked=$isLiked, rating=$rating")
        val body = buildMap<String, Any?> {
            put("reviewed_team_identity", reviewedTeamIdentity)
            put("is_liked", isLiked)
            rating?.let { put("rating", it) }
            comment?.takeIf { it.isNotBlank() }?.let { put("comment", it) }
        }
        val response = socialApi.submitMatchReview(roomId, body, token)
        if (!response.isSuccessful) {
            val message = parseErrorMessage(response)
            throw SocialException(message)
        }
        response.body() ?: throw SocialException("空响应体")
    }

    /**
     * 获取用户公开资料。
     * @param userId 目标用户 ID
     * @param token 认证 token（可为 null 表示游客）
     */
    suspend fun getUserProfile(
        userId: String,
        token: String?,
    ): JsonObject = withContext(Dispatchers.IO) {
        Log.d("LoyShowdown", "[SocialRepository.getUserProfile] userId=$userId")
        val response = socialApi.getUserProfile(userId, token)
        if (!response.isSuccessful) {
            val message = parseErrorMessage(response)
            throw SocialException(message)
        }
        response.body() ?: throw SocialException("空响应体")
    }

    // ── 阵容广场（对齐 Flutter social_api_client 的 lineup 系列） ──

    /**
     * 广场列表 GET /social/lineups（支持匿名浏览，登录用户额外获得个性化状态）。
     *
     * @param sortBy 排序：'latest'（最新）/ 'popular'（热门），对齐 Flutter PlazaListQuery
     * @param tag 标签过滤（null/空 不过滤）
     * @param keyword 关键词搜索（null/空 不搜索）
     * @param page 页码（1 基，默认 1）
     * @param pageSize 页大小（默认 20）
     * @param token 认证 token（null 表示游客）
     * @return 分享阵容列表
     */
    suspend fun listLineups(
        sortBy: String,
        tag: String?,
        keyword: String?,
        page: Int = 1,
        pageSize: Int = 20,
        token: String?,
    ): List<SharedLineup> = withContext(Dispatchers.IO) {
        Log.d("LoyShowdown", "[SocialRepository.listLineups] sortBy=$sortBy tag=$tag keyword=$keyword page=$page")
        val response = socialApi.listLineups(sortBy, page, pageSize, tag, keyword, token)
        if (!response.isSuccessful) throw SocialException(parseErrorMessage(response))
        val body = response.body() ?: throw SocialException("空响应体")
        // B2（2026-10-27 · L1-019）：非数组响应（网关错误页/包装对象）显式报错，
        // 禁止静默落成空列表（用户会把「接口坏了」误读成「广场没人发阵容」）。
        return@withContext runCatching { SharedLineup.parseList(body) }.getOrElse {
            Log.e("LoyShowdown", "[SocialRepository.listLineups] 响应非预期格式: $it")
            throw SocialException("阵容列表响应格式异常，请稍后重试")
        }
    }

    /**
     * 我的已发布阵容 GET /social/lineups/mine（ADR-234 AD-4 自愈对账数据源）。
     *
     * 与广场列表同一形状（`SharedLineupSummary` 裸数组），差别是**恒带登录态**且自
     * 2026-10-30 起每条含 `source_team_local_id`（发布幂等键 / 对账键；历史行 null）。
     */
    suspend fun listMyLineups(token: String): List<SharedLineup> = withContext(Dispatchers.IO) {
        // token 原样透传：`AuthHeaderNormalizer`（app/di/NetworkModule.kt）会给缺前缀的补
        // "Bearer "，传 "Bearer xxx" 也安全（startsWith 守卫）。与 publishLineup 同口径。
        val response = socialApi.listMyLineups(token)
        if (!response.isSuccessful) throw SocialException(parseErrorMessage(response))
        val body = response.body() ?: throw SocialException("空响应体")
        return@withContext runCatching { SharedLineup.parseList(body) }.getOrElse {
            Log.e("LoyShowdown", "[SocialRepository.listMyLineups] 响应非预期格式: $it")
            throw SocialException("我的阵容响应格式异常，请稍后重试")
        }
    }

    /**
     * 广场详情 GET /social/lineups/{lineupId}（支持匿名浏览）。
     */
    suspend fun getLineup(
        lineupId: String,
        token: String?,
    ): SharedLineup = withContext(Dispatchers.IO) {
        Log.d("LoyShowdown", "[SocialRepository.getLineup] lineupId=$lineupId")
        val response = socialApi.getLineup(lineupId, token)
        if (!response.isSuccessful) throw SocialException(parseErrorMessage(response))
        val body = response.body() ?: throw SocialException("空响应体")
        SharedLineup.fromDetailJson(body)
    }

    /**
     * 广场评论列表 GET /social/lineups/{lineupId}/comments（支持匿名浏览）。
     */
    suspend fun getLineupComments(
        lineupId: String,
        token: String?,
    ): List<SharedLineupComment> = withContext(Dispatchers.IO) {
        Log.d("LoyShowdown", "[SocialRepository.getLineupComments] lineupId=$lineupId")
        val response = socialApi.getLineupComments(lineupId, token)
        if (!response.isSuccessful) throw SocialException(parseErrorMessage(response))
        val body = response.body() ?: throw SocialException("空响应体")
        SharedLineupComment.parseList(body)
    }

    /**
     * 发表广场评论 POST /social/lineups/{lineupId}/comments（需登录）。
     *
     * @param parentCommentId 回复目标评论 ID（null=普通评论），对齐 Flutter 回复模式。
     *   B1 修正（2026-10-27）：服务端 CreateLineupCommentRequest 只认 **`parent_id`**，
     *   此前误发 `parent_comment_id` 被忽略 → Android 的回复全部变成顶层评论。
     */
    suspend fun postLineupComment(
        lineupId: String,
        content: String,
        parentCommentId: String?,
        token: String,
    ): JsonObject = withContext(Dispatchers.IO) {
        Log.d("LoyShowdown", "[SocialRepository.postLineupComment] lineupId=$lineupId")
        val body = mutableMapOf("content" to content)
        if (!parentCommentId.isNullOrEmpty()) body["parent_id"] = parentCommentId
        val response = socialApi.postLineupComment(lineupId, body, token)
        if (!response.isSuccessful) throw SocialException(parseErrorMessage(response))
        response.body() ?: throw SocialException("空响应体")
    }

    /**
     * 点赞 toggle POST /social/lineups/{lineupId}/like（需登录）。
     */
    suspend fun toggleLineupLike(
        lineupId: String,
        token: String,
    ): JsonObject = withContext(Dispatchers.IO) {
        Log.d("LoyShowdown", "[SocialRepository.toggleLineupLike] lineupId=$lineupId")
        val response = socialApi.toggleLineupLike(lineupId, token)
        if (!response.isSuccessful) throw SocialException(parseErrorMessage(response))
        response.body() ?: throw SocialException("空响应体")
    }

    /**
     * 点踩 toggle POST /social/lineups/{lineupId}/dislike（需登录）。
     */
    suspend fun toggleLineupDislike(
        lineupId: String,
        token: String,
    ): JsonObject = withContext(Dispatchers.IO) {
        Log.d("LoyShowdown", "[SocialRepository.toggleLineupDislike] lineupId=$lineupId")
        val response = socialApi.toggleLineupDislike(lineupId, token)
        if (!response.isSuccessful) throw SocialException(parseErrorMessage(response))
        response.body() ?: throw SocialException("空响应体")
    }

    /**
     * 复制 toggle POST /social/lineups/{lineupId}/copy（需登录）。
     */
    suspend fun toggleLineupCopy(
        lineupId: String,
        token: String,
    ): JsonObject = withContext(Dispatchers.IO) {
        Log.d("LoyShowdown", "[SocialRepository.toggleLineupCopy] lineupId=$lineupId")
        val response = socialApi.toggleLineupCopy(lineupId, token)
        if (!response.isSuccessful) throw SocialException(parseErrorMessage(response))
        response.body() ?: throw SocialException("空响应体")
    }

    /**
     * 取消分享（软删除阵容，作者本人）DELETE /social/lineups/{lineupId}。
     *
     * 对齐 Flutter SocialNotifier.unshareLineup：仅取消广场展示，本地队伍保留；
     * 本地回写（is_shared=0，保留 sharedLineupId）由 PlazaLineupDetailViewModel
     * 按 sourceTeamLocalId 命中本地队伍执行（ADR-028 第二部分）。
     */
    suspend fun unshareLineup(
        lineupId: String,
        token: String,
    ): JsonObject = withContext(Dispatchers.IO) {
        Log.d("LoyShowdown", "[SocialRepository.unshareLineup] lineupId=$lineupId")
        val response = socialApi.unshareLineup(lineupId, token)
        if (!response.isSuccessful) throw SocialException(parseErrorMessage(response))
        response.body() ?: throw SocialException("空响应体")
    }

    /**
     * 发布分享阵容 POST /social/lineups（需登录）。
     *
     * 对齐 Flutter SocialNotifier.publishLineup（请求体字段与服务端 _handlePublishLineup 一致）。
     * 仅携带非空字段（Gson 对 Map 中 null 值会序列化为 `"key":null`，故用 if 守卫省略）。
     *
     * @param title 标题（必填，服务端校验非空）
     * @param description 描述（null/空 = 不携带）
     * @param teamSnapshot 完整阵容快照（SavedTeamSpec JSON，构造见 TeamEditViewModel.buildTeamSnapshotForPublish）
     * @param resonanceMagicName 共鸣魔法名（null = 不携带；[TODO-魔法] 权威源在 Rust Core）
     * @param tags 标签列表（空 = 不携带，服务端默认空数组）
     * @param sourceTeamLocalId 本地队伍 ID（B1 2026-10-27 起服务端接收并入库；null/空 = 不携带）
     * @param analysisJson 引擎分析快照原文（B63 2026-11-28 · ADR-402；null/空白 = 不携带，
     *   发布照常成功；调用方须保证其为 JSON 对象且 ≤[ANALYSIS_JSON_MAX_BYTES]）
     * @param token 认证 token（已登录）
     * @return 发布响应（完整 SharedLineup，主键字段 = **`id`**）
     */
    suspend fun publishLineup(
        title: String,
        description: String?,
        teamSnapshot: JsonObject,
        resonanceMagicName: String?,
        tags: List<String>,
        sourceTeamLocalId: String,
        analysisJson: String? = null,
        token: String,
    ): JsonObject = withContext(Dispatchers.IO) {
        Log.d("LoyShowdown", "[SocialRepository.publishLineup] title=$title, tags=$tags")
        val body = buildLineupPublishBody(
            title = title,
            teamSnapshotJson = teamSnapshot.toString(),
            tags = tags,
            description = description,
            resonanceMagicName = resonanceMagicName,
            sourceTeamLocalId = sourceTeamLocalId,
            analysisJson = analysisJson,
        )
        val response = socialApi.publishLineup(body, token)
        if (!response.isSuccessful) throw SocialException(parseErrorMessage(response))
        response.body() ?: throw SocialException("空响应体")
    }

    /**
     * 编辑已发布阵容 PUT /social/lineups/{lineupId}（需登录，仅作者）。
     *
     * B1 新增（2026-10-27）：此前 Android 永远 POST——已发布队伍再次发布会产生广场重复
     * 记录且本地不指向新记录，用户视角即「发布失败/没生效」。对齐 Web（有 sharedLineupId
     * 即走 PUT）与 Rust UpdateLineupRequest：字段全部可选、按字段更新。
     * 注意服务端 PUT 契约不含 resonance_magic_name（无法经此更新共鸣魔法，与 Web 一致），
     * 也不含 source_team_local_id（首发布时已入库，编辑不改写）。
     * B63（2026-11-28 · ADR-402）：支持 `analysis_json`（发布时引擎分析快照；null/空白
     * = 不携带，服务端仅在快照变更且未带新分析时清旧快照）。
     *
     * @return 更新后的完整 SharedLineup（主键字段 = `id`，与传入 lineupId 一致）
     */
    suspend fun updateLineup(
        lineupId: String,
        title: String,
        description: String?,
        teamSnapshot: JsonObject,
        tags: List<String>,
        analysisJson: String? = null,
        token: String,
    ): JsonObject = withContext(Dispatchers.IO) {
        Log.d("LoyShowdown", "[SocialRepository.updateLineup] lineupId=$lineupId, tags=$tags")
        val body = buildLineupPublishBody(
            title = title,
            teamSnapshotJson = teamSnapshot.toString(),
            tags = tags,
            description = description,
            analysisJson = analysisJson,
        )
        val response = socialApi.updateLineup(lineupId, body, token)
        if (response.code() == 404) throw LineupNotFoundException(lineupId)
        if (!response.isSuccessful) throw SocialException(parseErrorMessage(response))
        response.body() ?: throw SocialException("空响应体")
    }

    /**
     * 阵容评论点赞 toggle POST /social/comments/{commentId}/like（需登录）。
     *
     * 对齐 Flutter SocialNotifier.toggleCommentLike；服务端路由已注册
     *（social_routes.dart /comments/<id>/like，2026-08-06 接线），可直接调用。
     */
    suspend fun toggleLineupCommentLike(
        commentId: String,
        token: String,
    ): JsonObject = withContext(Dispatchers.IO) {
        Log.d("LoyShowdown", "[SocialRepository.toggleLineupCommentLike] commentId=$commentId")
        val response = socialApi.toggleLineupCommentLike(commentId, token)
        if (!response.isSuccessful) throw SocialException(parseErrorMessage(response))
        response.body() ?: throw SocialException("空响应体")
    }

    /**
     * 我的主页资料 GET /social/profiles/me（需登录）。
     * 响应含 username / avatar_url / signature / level / coins 等（对齐 _profileToJson）。
     */
    suspend fun getMyProfile(token: String): JsonObject = withContext(Dispatchers.IO) {
        Log.d("LoyShowdown", "[SocialRepository.getMyProfile]")
        val response = socialApi.getMyProfile(token)
        if (!response.isSuccessful) throw SocialException(parseErrorMessage(response))
        response.body() ?: throw SocialException("空响应体")
    }

    /**
     * 每日首次登录领币 POST /social/coins/daily-login（幂等，需登录）。
     * 返回 DailyLoginCoinResult 等价 JSON：{awarded, balance, already_claimed}。
     */
    suspend fun claimDailyLoginCoins(token: String): JsonObject = withContext(Dispatchers.IO) {
        Log.d("LoyShowdown", "[SocialRepository.claimDailyLoginCoins]")
        val response = socialApi.claimDailyLoginCoins(token)
        if (!response.isSuccessful) throw SocialException(parseErrorMessage(response))
        response.body() ?: throw SocialException("空响应体")
    }

    /**
     * 洛奕币消耗 POST /social/coins/deduct（需登录）。
     *
     * 当前唯一场景：浮窗助手 5 币/局（reason="floating_assistant"，reference_id=对局 battle_uid）。
     * 余额不足（400 {"error":"insufficient_balance"}）→ 抛 [SocialException]（message="insufficient_balance"），
     * 调用方据此弹「洛奕币余额不足」轻提示。
     */
    suspend fun deductCoins(
        reason: String,
        referenceId: String?,
        token: String,
    ): JsonObject = withContext(Dispatchers.IO) {
        Log.d("LoyShowdown", "[SocialRepository.deductCoins] reason=$reason")
        val body = buildMap {
            put("reason", reason)
            if (!referenceId.isNullOrBlank()) put("reference_id", referenceId)
        }
        val response = socialApi.deductCoins(body, token)
        if (!response.isSuccessful) {
            // 余额不足属业务错误（非网络故障）：透传 error 字段 + 整个错误体供调用方消费
            // （错误体含 balance，见 [SocialException.errorBody]）。
            // 注意：`errorBody().string()` **只能读一次**——故先解析成 JsonObject，
            // 错误码与兜底文案都从它派生；否则后读的一方会拿到空串而退化成 "HTTP 400"。
            val errorJson = try {
                response.errorBody()?.string()?.let { JsonParser.parseString(it).asJsonObject }
            } catch (_: Exception) {
                null
            }
            val message = errorJson?.get("error")?.asString
                ?: errorJson?.get("message")?.asString
                ?: "HTTP ${response.code()}"
            throw SocialException(message, errorBody = errorJson)
        }
        response.body() ?: throw SocialException("空响应体")
    }

    /**
     * 更新个人资料 PATCH /social/profiles/me（需登录，对齐 Flutter UpdateProfileRequest）。
     * @param username 新用户名（null = 不修改）
     * @param signature 新签名/简介（null = 不修改；服务端限 200 字符）
     * @param followersListVisible 粉丝列表可见性（1=公开 0=仅自己；null = 不修改）
     * @param followingListVisible 关注列表可见性（1=公开 0=仅自己；null = 不修改）
     * @param profileVisible 主页可见性（"public"/"private"；null = 不修改）
     * @param isAnonymous 匿名参与开关（DBT-PROTO-010，2026-09-20；null = 不修改。
     *   服务端语义为展示期掩码、非破坏性：置 true 后所有作者展示位显示「匿名用户」且头像置空）
     */
    suspend fun updateProfile(
        username: String?,
        signature: String?,
        token: String,
        followersListVisible: Int? = null,
        followingListVisible: Int? = null,
        profileVisible: String? = null,
        isAnonymous: Boolean? = null,
    ): JsonObject = withContext(Dispatchers.IO) {
        Log.d("LoyShowdown", "[SocialRepository.updateProfile] username=$username")
        val body = buildMap<String, Any?> {
            if (username != null) put("username", username)
            if (signature != null) put("signature", signature)
            if (followersListVisible != null) put("followers_list_visible", followersListVisible)
            if (followingListVisible != null) put("following_list_visible", followingListVisible)
            if (profileVisible != null) put("profile_visible", profileVisible)
            if (isAnonymous != null) put("is_anonymous", isAnonymous)
        }
        val response = socialApi.updateProfile(body, token)
        if (!response.isSuccessful) throw SocialException(parseErrorMessage(response))
        response.body() ?: throw SocialException("空响应体")
    }

    /**
     * 设置头像 POST /social/profiles/me/avatar（JSON body，需登录）。
     *
     * ADR-049 AD-2（2026-09-20 服务端已真实落库 `users.avatar_url`）：
     * - body `{"avatar_url": "<url>"}`；传 null / 空串 = 清空头像；
     * - 服务端**不接收 multipart**（路由为 `Json<serde_json::Value>`，原 multipart 实现会 415），
     *   也不解析图片内容（真实上传 / 对象存储另行立项，ADR-049 AD-6）——
     *   客户端只负责产出可直接渲染的 URL（Android 无图床，传 256px JPEG data URL，见 AccountViewModel）。
     * - 返回 `{"avatar_url": "..."}`（清空时为空串）。
     */
    suspend fun uploadAvatar(
        avatarUrl: String?,
        token: String,
    ): JsonObject = withContext(Dispatchers.IO) {
        Log.d(
            "LoyShowdown",
            "[SocialRepository.uploadAvatar] url=${if (avatarUrl.isNullOrEmpty()) "(清空)" else "len=${avatarUrl.length}"}",
        )
        // 键恒存在：Gson 对 Map 的 null 值会整键省略（serializeNulls 默认 false），
        // 服务端把「缺 key」判为 400、把「空串」判为清空 —— 故 null 归一为空串上送。
        val body = mapOf<String, Any?>("avatar_url" to (avatarUrl ?: ""))
        val response = socialApi.uploadAvatar(body, token)
        if (!response.isSuccessful) throw SocialException(parseErrorMessage(response))
        response.body() ?: throw SocialException("空响应体")
    }

    /**
     * 拉黑用户 POST /social/users/{userId}/block（需登录）。
     *
     * 对齐 Flutter SocialNotifier.blockUser：拉黑后对方发布的阵容不再出现在广场。
     */
    suspend fun blockUser(
        userId: String,
        token: String,
    ): JsonObject = withContext(Dispatchers.IO) {
        Log.d("LoyShowdown", "[SocialRepository.blockUser] userId=$userId")
        val response = socialApi.blockUser(userId, token)
        if (!response.isSuccessful) throw SocialException(parseErrorMessage(response))
        response.body() ?: throw SocialException("空响应体")
    }

    /**
     * 取消拉黑 DELETE /social/users/{userId}/block（需登录）。
     *
     * 对齐 Flutter SocialNotifier.unblockUser（battle-server social_routes.dart _handleUnblockUser）。
     */
    suspend fun unblockUser(
        userId: String,
        token: String,
    ): JsonObject = withContext(Dispatchers.IO) {
        Log.d("LoyShowdown", "[SocialRepository.unblockUser] userId=$userId")
        val response = socialApi.unblockUser(userId, token)
        if (!response.isSuccessful) throw SocialException(parseErrorMessage(response))
        response.body() ?: throw SocialException("空响应体")
    }

    /**
     * 黑名单列表 GET /social/blacklist（需登录）。
     *
     * 实际实现效果（2026-08-31 契约修正；2026-09-20 ADR-049 昵称/头像透传）：
     * 服务端返回**裸 JSON 数组** `Vec<BlacklistEntry>`（非 `{"blacklist":[...]}` 包装对象），
     * 元素字段：`blocked_account_id/username/avatar_url/reason/created_at`
     * （`username` JOIN users 表取得，`avatar_url` 为 ADR-049 起真实回填的头像，均可空）。
     *
     * @return 黑名单项列表（含真实用户名与头像，供 UI 渲染；空值由 UI 回落占位）
     */
    suspend fun listBlacklist(token: String): List<BlacklistUserRecord> = withContext(Dispatchers.IO) {
        Log.d("LoyShowdown", "[SocialRepository.listBlacklist]")
        val response = socialApi.listBlacklist(token)
        if (!response.isSuccessful) throw SocialException(parseErrorMessage(response))
        val body = response.body() ?: throw SocialException("空响应体")
        // 服务端返回裸数组，直接遍历（旧契约 {"blacklist":[...]} 已废弃）
        body.mapNotNull { elem ->
            if (!elem.isJsonObject) return@mapNotNull null
            val obj = elem.asJsonObject
            val id = obj.get("blocked_account_id")?.takeIf { !it.isJsonNull }?.asString ?: return@mapNotNull null
            BlacklistUserRecord(
                blockedAccountId = id,
                username = obj.get("username")?.takeIf { !it.isJsonNull }?.asString.orEmpty(),
                avatarUrl = obj.get("avatar_url")?.takeIf { !it.isJsonNull }?.asString,
                createdAt = obj.get("created_at")?.takeIf { !it.isJsonNull }?.asString ?: "",
                // DBT-PROTO-010（2026-09-20）：服务端真实匿名标志（掩码由服务端完成）。
                isAnonymous = obj.get("is_anonymous")?.takeIf { !it.isJsonNull }
                    ?.let { runCatching { it.asBoolean }.getOrDefault(false) } ?: false,
            )
        }
    }

    /**
     * 黑名单条目（对齐 GET /social/blacklist 元素）。
     *
     * ADR-049（2026-09-20）：[username] / [avatarUrl] 为服务端真实值（JOIN users）；
     * 两者缺失时均为空（UI 按「未知用户」+ 首字占位兜底，禁止伪造）。
     * DBT-PROTO-010（2026-09-20）：[isAnonymous] 为服务端真实匿名标志；true 时
     * [username] 已被服务端就地掩码为「匿名用户」、[avatarUrl] 已为 null。
     */
    data class BlacklistUserRecord(
        val blockedAccountId: String,
        val username: String,
        val avatarUrl: String?,
        val createdAt: String,
        val isAnonymous: Boolean = false,
    )

    /**
     * 关注列表 GET /social/profiles/{accountId}/following（分页，需登录）。
     *
     * 通讯录数据源。响应键 "items"（非 "users"），元素
     * {"user_id","username","followed_at","avatar_url","is_following","is_anonymous"}；
     * ADR-049（2026-09-20）：`avatar_url` 已真实返回（null = 未设置头像）；
     * 遗留收尾（2026-09-20）：`is_following` 已真实返回（**当前查看者视角**）；
     * DBT-PROTO-010（2026-09-20）：`is_anonymous` 已真实返回（true 时 username/avatar
     * 已被服务端就地掩码，客户端可据此走专属匿名展示）。
     *
     * @param accountId 被查看用户的账号 ID
     * @param page 页码（1 基）
     * @param pageSize 每页条数（默认 20）
     * @return 关注记录 + totalCount
     */
    suspend fun getFollowing(
        accountId: String,
        page: Int = 1,
        pageSize: Int = 20,
        token: String,
    ): FollowListResult = withContext(Dispatchers.IO) {
        Log.d("LoyShowdown", "[SocialRepository.getFollowing] accountId=$accountId page=$page")
        val response = socialApi.getFollowing(accountId, page, pageSize, token)
        if (!response.isSuccessful) throw SocialException(parseErrorMessage(response))
        val body = response.body() ?: throw SocialException("空响应体")
        parseFollowUsers(body)
    }

    /**
     * 粉丝列表 GET /social/profiles/{accountId}/followers（分页，需登录）。
     */
    suspend fun getFollowers(
        accountId: String,
        page: Int = 1,
        pageSize: Int = 20,
        token: String,
    ): FollowListResult = withContext(Dispatchers.IO) {
        Log.d("LoyShowdown", "[SocialRepository.getFollowers] accountId=$accountId page=$page")
        val response = socialApi.getFollowers(accountId, page, pageSize, token)
        if (!response.isSuccessful) throw SocialException(parseErrorMessage(response))
        val body = response.body() ?: throw SocialException("空响应体")
        parseFollowUsers(body)
    }

    /**
     * 关注用户 POST /social/profiles/{userId}/follow（需登录）。
     */
    suspend fun followUser(
        userId: String,
        token: String,
    ): JsonObject = withContext(Dispatchers.IO) {
        Log.d("LoyShowdown", "[SocialRepository.followUser] userId=$userId")
        val response = socialApi.followUser(userId, token)
        if (!response.isSuccessful) throw SocialException(parseErrorMessage(response))
        response.body() ?: throw SocialException("空响应体")
    }

    /**
     * 取消关注 DELETE /social/profiles/{userId}/follow（需登录）。
     */
    suspend fun unfollowUser(
        userId: String,
        token: String,
    ): JsonObject = withContext(Dispatchers.IO) {
        Log.d("LoyShowdown", "[SocialRepository.unfollowUser] userId=$userId")
        val response = socialApi.unfollowUser(userId, token)
        if (!response.isSuccessful) throw SocialException(parseErrorMessage(response))
        response.body() ?: throw SocialException("空响应体")
    }

    /**
     * 某作者的公开阵容列表 GET /social/profiles/{accountId}/lineups。
     *
     * 对齐 Flutter fetchSharedLineupsByAuthor（用户主页「阵容」Tab 数据源）。
     * 服务端仅返回 is_active=1 的活跃阵容（他人视角）。
     *
     * @param accountId 目标用户账号 ID
     * @param token 认证 token（null 表示游客）
     */
    suspend fun fetchSharedLineupsByAuthor(
        accountId: String,
        token: String?,
    ): List<SharedLineup> = withContext(Dispatchers.IO) {
        Log.d("LoyShowdown", "[SocialRepository.fetchSharedLineupsByAuthor] accountId=$accountId")
        val response = socialApi.fetchSharedLineupsByAuthor(accountId, token = token)
        if (!response.isSuccessful) throw SocialException(parseErrorMessage(response))
        val body = response.body() ?: throw SocialException("空响应体")
        SharedLineup.parseList(body)
    }

    /**
     * 精灵培养投稿广场列表 GET /social/pet-builds（支持匿名，登录用户带个性化状态）。
     *
     * 对齐 Flutter listSharedPetBuilds（keyword=精灵名搜索 / authorAccountId=作者过滤，
     * 用户主页精灵 Tab 数据源；本人主页用 [listMyPetBuilds]）。
     */
    suspend fun listSharedPetBuilds(
        keyword: String?,
        sortBy: String = "latest",
        token: String?,
        authorAccountId: String? = null,
    ): List<SharedPetBuild> = withContext(Dispatchers.IO) {
        Log.d("LoyShowdown", "[SocialRepository.listSharedPetBuilds] keyword=$keyword, sortBy=$sortBy, authorAccountId=$authorAccountId")
        val response = socialApi.listSharedPetBuilds(sortBy, 1, 20, keyword, null, authorAccountId, token)
        if (!response.isSuccessful) throw SocialException(parseErrorMessage(response))
        val body = response.body() ?: throw SocialException("空响应体")
        SharedPetBuild.parseList(body)
    }

    /**
     * 发布精灵培养投稿 POST /social/pet-builds（需登录，对齐 Web createPetBuild）。
     *
     * @param title 投稿标题（= 配置名称，留空已由调用方兜底为「精灵名·形态名」）
     * @param description 投稿描述（可空；Android 无独立发布描述字段，恒传 null）
     * @param buildSnapshotJson 精灵培养快照 **JSON 字符串**（Rust 服务端契约，非嵌套对象）
     * @param tags 标签列表
     * @param sourceBuildLocalId 来源本地配置 ID（仅作者可见，用于关联本地 pet_build）
     * @param token 认证 token（需登录）
     * @return 服务端投稿 ID（UUID，本地回写 shared_build_id 用）
     */
    suspend fun publishPetBuild(
        title: String,
        description: String?,
        buildSnapshotJson: String,
        tags: List<String>,
        sourceBuildLocalId: String?,
        token: String,
    ): String = withContext(Dispatchers.IO) {
        Log.d("LoyShowdown", "[SocialRepository.publishPetBuild] title=$title")
        val body = buildMap<String, Any?> {
            put("title", title)
            if (description != null) put("description", description)
            put("build_snapshot_json", buildSnapshotJson)
            put("tags", tags)
            if (sourceBuildLocalId != null) put("source_build_local_id", sourceBuildLocalId)
        }
        val response = socialApi.publishPetBuild(body, token)
        if (!response.isSuccessful) throw SocialException(parseErrorMessage(response))
        val json = response.body() ?: throw SocialException("空响应体")
        json.get("id")?.takeIf { !it.isJsonNull }?.asString
            ?: throw SocialException("发布响应缺少 id")
    }

    /**
     * 更新已发布投稿 PUT /social/pet-builds/{buildId}（需登录 + 所有权，对齐 Web updatePetBuild）。
     *
     * 服务端逐字段更新并 version+1；仅作者可编辑。
     */
    suspend fun updatePetBuild(
        buildId: String,
        title: String,
        description: String?,
        buildSnapshotJson: String,
        tags: List<String>,
        token: String,
    ) = withContext(Dispatchers.IO) {
        Log.d("LoyShowdown", "[SocialRepository.updatePetBuild] buildId=$buildId, title=$title")
        val body = buildMap<String, Any?> {
            put("title", title)
            if (description != null) put("description", description)
            put("build_snapshot_json", buildSnapshotJson)
            put("tags", tags)
        }
        val response = socialApi.updatePetBuild(buildId, body, token)
        if (!response.isSuccessful) throw SocialException(parseErrorMessage(response))
    }

    /** 撤回投稿 DELETE /social/pet-builds/{buildId}（软删除，需登录 + 所有权）。 */
    suspend fun deletePetBuild(
        buildId: String,
        token: String,
    ) = withContext(Dispatchers.IO) {
        Log.d("LoyShowdown", "[SocialRepository.deletePetBuild] buildId=$buildId")
        val response = socialApi.deletePetBuild(buildId, token)
        if (!response.isSuccessful) throw SocialException(parseErrorMessage(response))
    }

    /** 我的投稿列表 GET /social/pet-builds/mine（需登录；含已撤回 is_active=false 项）。 */
    suspend fun listMyPetBuilds(token: String): List<SharedPetBuild> = withContext(Dispatchers.IO) {
        Log.d("LoyShowdown", "[SocialRepository.listMyPetBuilds]")
        val response = socialApi.listMyPetBuilds(token)
        if (!response.isSuccessful) throw SocialException(parseErrorMessage(response))
        val body = response.body() ?: throw SocialException("空响应体")
        SharedPetBuild.parseList(body)
    }

    /** 投稿详情 GET /social/pet-builds/{buildId}（支持匿名；完整版含 build_snapshot_json）。 */
    suspend fun getPetBuild(
        buildId: String,
        token: String?,
    ): SharedPetBuild = withContext(Dispatchers.IO) {
        Log.d("LoyShowdown", "[SocialRepository.getPetBuild] buildId=$buildId")
        val response = socialApi.getPetBuild(buildId, token)
        if (!response.isSuccessful) throw SocialException(parseErrorMessage(response))
        val body = response.body() ?: throw SocialException("空响应体")
        SharedPetBuild.fromJson(body)
    }

    /** 投稿评论列表 GET /social/pet-builds/{buildId}/comments（支持匿名；含 replies 树）。 */
    suspend fun getPetBuildComments(
        buildId: String,
        token: String?,
    ): List<SharedPetBuildComment> = withContext(Dispatchers.IO) {
        Log.d("LoyShowdown", "[SocialRepository.getPetBuildComments] buildId=$buildId")
        val response = socialApi.getPetBuildComments(buildId, token)
        if (!response.isSuccessful) throw SocialException(parseErrorMessage(response))
        val body = response.body() ?: throw SocialException("空响应体")
        SharedPetBuildComment.parseList(body)
    }

    /** 发投稿评论 POST /social/pet-builds/{buildId}/comments（需登录；parentCommentId 非空为二级回复）。 */
    suspend fun postPetBuildComment(
        buildId: String,
        content: String,
        parentCommentId: String?,
        token: String,
    ): JsonObject = withContext(Dispatchers.IO) {
        Log.d("LoyShowdown", "[SocialRepository.postPetBuildComment] buildId=$buildId")
        val body = buildMap {
            put("content", content)
            parentCommentId?.let { put("parent_comment_id", it) }
        }
        val response = socialApi.postPetBuildComment(buildId, body, token)
        if (!response.isSuccessful) throw SocialException(parseErrorMessage(response))
        response.body() ?: throw SocialException("空响应体")
    }

    /** 互动 toggle 结果（对齐 Rust toggle_interaction 响应 {"active","count"}）。 */
    data class PetBuildInteractionResult(
        val active: Boolean,
        val count: Int,
    )

    /** 投稿点赞 toggle POST /social/pet-builds/{buildId}/like（需登录）。 */
    suspend fun togglePetBuildLike(
        buildId: String,
        token: String,
    ): PetBuildInteractionResult = togglePetBuildInteraction(buildId, token, like = true)

    /** 投稿点踩 toggle POST /social/pet-builds/{buildId}/dislike（需登录）。 */
    suspend fun togglePetBuildDislike(
        buildId: String,
        token: String,
    ): PetBuildInteractionResult = togglePetBuildInteraction(buildId, token, like = false)

    private suspend fun togglePetBuildInteraction(
        buildId: String,
        token: String,
        like: Boolean,
    ): PetBuildInteractionResult = withContext(Dispatchers.IO) {
        Log.d("LoyShowdown", "[SocialRepository.togglePetBuildInteraction] buildId=$buildId, like=$like")
        val response = if (like) {
            socialApi.togglePetBuildLike(buildId, token)
        } else {
            socialApi.togglePetBuildDislike(buildId, token)
        }
        if (!response.isSuccessful) throw SocialException(parseErrorMessage(response))
        val json = response.body() ?: throw SocialException("空响应体")
        PetBuildInteractionResult(
            active = json.getBooleanOr("active", false),
            count = json.getIntOr("count", 0),
        )
    }

    /** 记录投稿复制 POST /social/pet-builds/{buildId}/copy（幂等，需登录）。 */
    suspend fun recordPetBuildCopy(
        buildId: String,
        token: String,
    ) = withContext(Dispatchers.IO) {
        Log.d("LoyShowdown", "[SocialRepository.recordPetBuildCopy] buildId=$buildId")
        val response = socialApi.recordPetBuildCopy(buildId, token)
        if (!response.isSuccessful) throw SocialException(parseErrorMessage(response))
    }

    // ── 图鉴评论（对齐 Flutter dex 系列，ADR-024） ──

    /**
     * 获取图鉴评论列表 GET /social/dex/{targetType}/{targetId}/comments（支持匿名）。
     *
     * @param targetType 目标类型（'pet' | 'skill'）
     * @param targetId 目标 ID（pet=家族键，skill=技能稳定键）
     * @param token 认证 token（null 表示游客）
     */
    suspend fun getDexComments(
        targetType: String,
        targetId: String,
        token: String?,
    ): List<DexComment> = withContext(Dispatchers.IO) {
        Log.d("LoyShowdown", "[SocialRepository.getDexComments] targetType=$targetType, targetId=$targetId")
        val response = socialApi.getDexComments(targetType, targetId, token)
        if (!response.isSuccessful) throw SocialException(parseErrorMessage(response))
        val body = response.body() ?: throw SocialException("空响应体")
        DexComment.parseList(body)
    }

    /**
     * 发表图鉴评论 POST /social/dex/{targetType}/{targetId}/comments（需登录）。
     *
     * @param parentCommentId 非 null 时为二级回复。
     */
    suspend fun postDexComment(
        targetType: String,
        targetId: String,
        content: String,
        parentCommentId: String? = null,
        token: String,
    ): JsonObject = withContext(Dispatchers.IO) {
        Log.d("LoyShowdown", "[SocialRepository.postDexComment] targetType=$targetType, targetId=$targetId")
        val body = buildMap {
            put("content", content)
            parentCommentId?.let { put("parent_comment_id", it) }
        }
        val response = socialApi.postDexComment(targetType, targetId, body, token)
        if (!response.isSuccessful) throw SocialException(parseErrorMessage(response))
        response.body() ?: throw SocialException("空响应体")
    }

    /** 切换图鉴评论点赞状态 POST /social/dex-comments/{commentId}/like（toggle，需登录）。 */
    suspend fun toggleDexCommentLike(
        commentId: String,
        token: String,
    ): JsonObject = withContext(Dispatchers.IO) {
        Log.d("LoyShowdown", "[SocialRepository.toggleDexCommentLike] commentId=$commentId")
        val response = socialApi.toggleDexCommentLike(commentId, token)
        if (!response.isSuccessful) throw SocialException(parseErrorMessage(response))
        response.body() ?: throw SocialException("空响应体")
    }

    /** 切换图鉴评论点踩状态 POST /social/dex-comments/{commentId}/dislike（toggle，需登录）。 */
    suspend fun toggleDexCommentDislike(
        commentId: String,
        token: String,
    ): JsonObject = withContext(Dispatchers.IO) {
        Log.d("LoyShowdown", "[SocialRepository.toggleDexCommentDislike] commentId=$commentId")
        val response = socialApi.toggleDexCommentDislike(commentId, token)
        if (!response.isSuccessful) throw SocialException(parseErrorMessage(response))
        response.body() ?: throw SocialException("空响应体")
    }

    /** 删除图鉴评论 DELETE /social/dex-comments/{commentId}（作者软删除，需登录）。 */
    suspend fun deleteDexComment(
        commentId: String,
        token: String,
    ): JsonObject = withContext(Dispatchers.IO) {
        Log.d("LoyShowdown", "[SocialRepository.deleteDexComment] commentId=$commentId")
        val response = socialApi.deleteDexComment(commentId, token)
        if (!response.isSuccessful) throw SocialException(parseErrorMessage(response))
        response.body() ?: throw SocialException("空响应体")
    }

    // ── 辅助 ──

    /** 关注/粉丝列表分页结果（服务端 items，无分页字段）。 */
    data class FollowListResult(
        val users: List<FollowUserRecord>,
        val totalCount: Int,
    )

    /**
     * 关注/粉丝记录（对齐 GET /social/profiles/{id}/following|followers 的 items 元素）。
     *
     * ADR-049（2026-09-20）：[avatarUrl] 为服务端真实头像；null = 未设置头像（UI 回落首字占位）。
     * 遗留收尾（2026-09-20）：[isFollowing] 已真实返回（当前查看者视角；旧「服务端不返回」
     * 注记已过时，硬编码 false 曾导致粉丝列表已回关者被误显示为未关注）。
     * DBT-PROTO-010（2026-09-20）：[isAnonymous] 为服务端真实匿名标志；true 时
     * [username] 已被服务端就地掩码为「匿名用户」、[avatarUrl] 已为 null。
     */
    data class FollowUserRecord(
        val accountId: String,
        val username: String,
        val avatarUrl: String?,
        val followedAt: String,
        val isFollowing: Boolean,
        val isAnonymous: Boolean = false,
    )

    private fun parseFollowUsers(body: JsonObject): FollowListResult {
        // 2026-08-31 契约修正：服务端响应键为 items（非 users），元素字段 user_id/username/followed_at；
        // ADR-049（2026-09-20）：avatar_url 已真实返回（null = 未设置头像 → UI 首字占位）；
        // 遗留收尾（2026-09-20）：is_following 已真实返回（查看者视角），兜底 false 仅兼容旧服务端；
        // DBT-PROTO-010（2026-09-20）：is_anonymous 已真实返回（true = 服务端已掩码）。
        val users = body.getAsJsonArrayOrNull("items")
            ?.mapNotNull { elem ->
                if (!elem.isJsonObject) return@mapNotNull null
                val obj = elem.asJsonObject
                val accountId = obj.get("user_id")?.takeIf { !it.isJsonNull }?.asString ?: return@mapNotNull null
                FollowUserRecord(
                    accountId = accountId,
                    username = obj.get("username")?.takeIf { !it.isJsonNull }?.asString ?: accountId,
                    avatarUrl = obj.get("avatar_url")?.takeIf { !it.isJsonNull }?.asString, // ADR-049：真实头像
                    followedAt = obj.get("followed_at")?.takeIf { !it.isJsonNull }?.asString ?: "",
                    isFollowing = obj.get("is_following")?.takeIf { !it.isJsonNull }
                        ?.let { runCatching { it.asBoolean }.getOrDefault(false) } ?: false,
                    isAnonymous = obj.get("is_anonymous")?.takeIf { !it.isJsonNull }
                        ?.let { runCatching { it.asBoolean }.getOrDefault(false) } ?: false,
                )
            }
            ?: emptyList()
        val total = body.get("total_count")?.takeIf { !it.isJsonNull && it.isJsonPrimitive }
            ?.let { runCatching { it.asInt }.getOrNull() }
            ?: users.size
        return FollowListResult(users = users, totalCount = total)
    }

    private fun JsonObject.getAsJsonArrayOrNull(key: String) =
        if (has(key) && get(key).isJsonArray) getAsJsonArray(key) else null

    private fun parseErrorMessage(response: retrofit2.Response<*>): String {
        return try {
            val errorBody = response.errorBody()?.string().orEmpty()
            val parsed = runCatching {
                JsonParser.parseString(errorBody).asJsonObject.get("message")?.asString
            }.getOrNull()
            // 2026-10-27：失败必留痕（此前只打请求前的 title/tags，发布失败只能靠猜）。
            android.util.Log.e(
                "LoyShowdown",
                "[SocialRepository] HTTP ${response.code()} body=${errorBody.take(300)}",
            )
            parsed ?: "HTTP ${response.code()}"
        } catch (_: Exception) {
            "HTTP ${response.code()}"
        }
    }
}