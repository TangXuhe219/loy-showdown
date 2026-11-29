package com.loyshowdown.core.data.repository

import android.util.Log
import com.google.gson.JsonArray
import com.google.gson.JsonObject
import com.loyshowdown.core.data.api.FormationTemplateApi
import com.loyshowdown.core.data.constants.ServerConfig
import com.loyshowdown.core.data.model.MatchupAnalyzer
import com.loyshowdown.core.data.model.PopularFormationTemplate
import com.loyshowdown.core.data.model.PetForm
import com.loyshowdown.core.data.model.TemplateRelatedLineup
import com.loyshowdown.core.data.model.getIntOr
import com.loyshowdown.core.data.model.getStringOrNull
import javax.inject.Inject
import javax.inject.Singleton
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext

/**
 * 阵容模板仓库 —— 广场「常见」热门模板 + 模板关联分享阵容。
 *
 * 实际实现效果（2026-09-16，对齐 Web plazaFormation.ts / Flutter formation_template_api_client）：
 * - [fetchPopularTemplates]：GET /formation-templates/popular（匿名可访问），服务端按
 *   time_range/season_id 对 updated_at 过滤 + usage_count 降序（时间过滤在服务端，非前端本地）
 * - [fetchRelatedLineups]：POST /formation-templates/related-lineups（匿名），按
 *   pet_identity_key（6 精灵名排序 '|' 拼接）身份匹配关联分享阵容
 * - 数据包族标识取 ServerConfig.PACK_FAMILY_ID 常量（与匹配/对战链路同真相源）
 *
 * ✅ 符合 L1-008（端点走 ServerConfig 常量）、L1-013（网络 IO 收敛 Repository）、L2-017（suspend + IO）
 */
@Singleton
class FormationTemplateRepository @Inject constructor(
    private val formationTemplateApi: FormationTemplateApi,
    private val authRepository: AuthRepository,
) {

    /** 非 2xx 统一异常（message 透传服务端错误体）。 */
    class FormationTemplateException(message: String) : Exception(message)

    // ── 批量常见配置（B4-3 实战模式对位，对齐 Web api/commonBuilds.ts）──

    /** 单形态常见配置（对齐 Web CommonBuildConfig；nature 增降维为引擎枚举名，双 null=中性）。 */
    data class CommonBuildConfig(
        val petFormUid: String,
        val source: String, // share | template
        val natureName: String?,
        val natureIncreased: String?,
        val natureDecreased: String?,
        val ivs: MatchupAnalyzer.Iv,
        val skillNames: List<String>,
        val traitName: String?,
        val usageCount: Int,
    )

    /** 会话级缓存（对齐 Web configCache 的缓存意图，TTL 简化为会话级；key = 形态 uid 集）。 */
    @Volatile
    private var commonBuildsCache: Pair<String, List<CommonBuildConfig>>? = null
    private val commonBuildsCacheLock = Any()

    /**
     * 批量拉取常见配置（POST /formation-templates/common-builds，需 JWT）。
     *
     * 实际实现效果：失败/未登录**静默返回 null**（增强能力，调用方回退理想口径，
     * 不抛错不弹窗，对齐 Web fetchCommonBuilds 降级语义）；10 分钟会话级缓存。
     */
    suspend fun fetchCommonBuilds(forms: List<PetForm>): List<CommonBuildConfig>? =
        withContext(Dispatchers.IO) {
            if (forms.isEmpty()) return@withContext null
            val cacheKey = forms.joinToString(",") { it.id }
            synchronized(commonBuildsCacheLock) {
                commonBuildsCache?.takeIf { it.first == cacheKey }?.let { return@withContext it.second }
            }

            val body = JsonObject().apply {
                addProperty("pack_family_id", ServerConfig.PACK_FAMILY_ID)
                addProperty("time_range", "30d")
                add("forms", JsonArray().apply {
                    forms.forEach { f ->
                        add(JsonObject().apply {
                            addProperty("pet_form_uid", f.id)
                            add("base_stats", JsonObject().apply {
                                addProperty("hp", f.hp)
                                addProperty("attack", f.attack)
                                addProperty("magic_attack", f.magicAttack)
                                addProperty("defense", f.defense)
                                addProperty("magic_defense", f.magicDefense)
                                addProperty("speed", f.speed)
                            })
                        })
                    }
                })
            }
            val token = authRepository.getAccessTokenValue()
            val response = runCatching {
                formationTemplateApi.fetchCommonBuilds(body, token?.let { "Bearer $it" })
            }.getOrElse {
                Log.w("LoyShowdown", "[FormationTemplateRepo.fetchCommonBuilds] 请求失败(降级 null): ${it.message}")
                return@withContext null
            }
            if (!response.isSuccessful) {
                Log.w("LoyShowdown", "[FormationTemplateRepo.fetchCommonBuilds] HTTP ${response.code()}(降级 null)")
                return@withContext null
            }
            val configs = response.body()?.getAsJsonArray("configs") ?: return@withContext null
            val parsed = configs.mapNotNull { el ->
                if (!el.isJsonObject) return@mapNotNull null
                val o = el.asJsonObject
                val nature = o.getAsJsonObject("nature")
                val ivs = o.getAsJsonObject("ivs")
                CommonBuildConfig(
                    petFormUid = o.getStringOrNull("pet_form_uid") ?: return@mapNotNull null,
                    source = o.getStringOrNull("source") ?: "template",
                    natureName = o.getStringOrNull("nature_name"),
                    natureIncreased = nature?.getStringOrNull("increased"),
                    natureDecreased = nature?.getStringOrNull("decreased"),
                    ivs = MatchupAnalyzer.Iv(
                        hp = ivs?.getIntOr("hp", 0) ?: 0,
                        attack = ivs?.getIntOr("attack", 0) ?: 0,
                        magicAttack = ivs?.getIntOr("magic_attack", 0) ?: 0,
                        defense = ivs?.getIntOr("defense", 0) ?: 0,
                        magicDefense = ivs?.getIntOr("magic_defense", 0) ?: 0,
                        speed = ivs?.getIntOr("speed", 0) ?: 0,
                    ),
                    skillNames = o.getAsJsonArray("skill_names")
                        ?.mapNotNull { if (it.isJsonPrimitive) it.asString else null }
                        .orEmpty(),
                    traitName = o.getStringOrNull("trait_name"),
                    usageCount = o.getIntOr("usage_count", 0),
                )
            }
            synchronized(commonBuildsCacheLock) {
                commonBuildsCache = cacheKey to parsed
            }
            parsed
        }

    /**
     * 广场「常见」热门模板列表。
     *
     * @param timeRange season（默认）/ 7d / 30d（对齐 Flutter PlazaCommonTimeRange.apiValue）
     * @param seasonId 赛季 ID（仅 season 模式生效；null = 当前活跃赛季）
     * @param limit 返回上限（服务端钳制 1-100，默认 20 与参考端一致）
     */
    suspend fun fetchPopularTemplates(
        timeRange: String = "season",
        seasonId: Int? = null,
        limit: Int = 20,
    ): List<PopularFormationTemplate> = withContext(Dispatchers.IO) {
        Log.d("LoyShowdown", "[FormationTemplateRepo.fetchPopularTemplates] timeRange=$timeRange, seasonId=$seasonId")
        val response = formationTemplateApi.getPopularTemplates(
            packFamilyId = ServerConfig.PACK_FAMILY_ID,
            limit = limit,
            timeRange = timeRange,
            seasonId = seasonId,
        )
        if (!response.isSuccessful) {
            throw FormationTemplateException("热门模板拉取失败(${response.code()})")
        }
        val body = response.body() ?: throw FormationTemplateException("空响应体")
        PopularFormationTemplate.parseList(body)
    }

    /**
     * 模板点赞 toggle（POST /formation-templates/{uid}/like，需登录；ADR-062 R5 接线，
     * API 层 toggleLike 既有端点补齐 Repo/VM/UI 三层消费）。
     *
     * 返回 (liked, like_count)；like_count 为服务端幂等 toggle 后的真实 COUNT。
     */
    suspend fun toggleTemplateLike(templateUid: String): Pair<Boolean, Int> = withContext(Dispatchers.IO) {
        val token = authRepository.getAccessTokenValue()
            ?: throw FormationTemplateException("请先登录后再点赞")
        val response = formationTemplateApi.toggleLike(templateUid, "Bearer $token")
        if (!response.isSuccessful) {
            throw FormationTemplateException("点赞失败(${response.code()})")
        }
        val body = response.body() ?: throw FormationTemplateException("空响应体")
        val liked = body.get("liked")?.takeIf { it.isJsonPrimitive }?.asBoolean
            ?: throw FormationTemplateException("点赞响应缺少 liked")
        val likeCount = body.get("like_count")?.takeIf { it.isJsonPrimitive }?.asInt ?: 0
        liked to likeCount
    }

    /**
     * 模板关联分享阵容（[petIdentityKey] = 6 精灵名排序后 '|' 拼接）。
     */
    suspend fun fetchRelatedLineups(petIdentityKey: String): List<TemplateRelatedLineup> =
        withContext(Dispatchers.IO) {
            Log.d("LoyShowdown", "[FormationTemplateRepo.fetchRelatedLineups] key=$petIdentityKey")
            val body = JsonObject().apply { addProperty("pet_identity_key", petIdentityKey) }
            val response = formationTemplateApi.fetchRelatedLineups(body)
            if (!response.isSuccessful) {
                throw FormationTemplateException("关联阵容拉取失败(${response.code()})")
            }
            val json = response.body() ?: throw FormationTemplateException("空响应体")
            TemplateRelatedLineup.parseList(json)
        }

    /** 由精灵名列表构造身份匹配键（排序后 '|' 拼接，对齐参考端 _ViewLineupsButton）。 */
    fun petIdentityKeyOf(petNames: List<String>): String =
        petNames.sorted().joinToString("|")
}
