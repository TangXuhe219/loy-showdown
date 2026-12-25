package com.loyshowdown.core.data.repository

import android.content.Context
import android.util.Log
import com.google.gson.JsonParser
import com.loyshowdown.core.data.constants.SkillNameFixes
import com.loyshowdown.core.data.model.CompositeWeights
import com.loyshowdown.core.data.model.PetDimensionScores
import com.loyshowdown.core.data.model.SkillScore
import dagger.hilt.android.qualifiers.ApplicationContext
import javax.inject.Inject
import javax.inject.Singleton
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock
import kotlinx.coroutines.withContext

/**
 * 精灵六维评级仓库（ADR-111）—— APK assets 本地公式产物加载。
 *
 * 实际实现效果：
 * - 读取路径：assets/seed_data/{pet_dimension_scores,skill_scores}.json
 *   （build.gradle.kts assets.srcDir("../../assets") 打包项目根 assets 目录；
 *   产物由 `cargo run -p data-pipeline --bin pet_rating_gen` 生成，随种子数据分发）；
 * - 首次加载后进程内缓存（双 Mutex 防并发重复解析）；
 * - 加载失败返回空 Map（评级雷达灰态兜底，不阻塞图鉴主流程——与
 *   EvaluationAssetRepository 抛异常不同：评级是增量展示面，静默降级即可）。
 *
 * 特性维不走本仓库（服务端社区聚合，见 TraitQuizRepository.ratingDetail）。
 *
 * ✅ 符合 L1-013（IO 收敛仓库层）、L2-017（Dispatchers.IO）
 */
@Singleton
class PetDimensionScoresRepository @Inject constructor(
    @ApplicationContext private val context: Context,
) {
    companion object {
        private const val DIMENSIONS_PATH = "seed_data/pet_dimension_scores.json"
        private const val SKILL_SCORES_PATH = "seed_data/skill_scores.json"
    }

    private val dimsMutex = Mutex()
    private val skillsMutex = Mutex()
    private var dimsCache: Map<String, PetDimensionScores>? = null
    private var skillScoresCache: Map<Long, SkillScore>? = null
    private var compositeWeightsCache: CompositeWeights? = null

    /** 产物版本（skill_scores.json generated_at_unix；ADR-115 反馈 seen_version 锚定，未加载 = null）。 */
    @Volatile private var skillScoresVersionCache: String? = null

    /** 形态评级表（formUid → 行；空 Map = 无数据/加载失败，UI 灰态）。 */
    suspend fun loadDimensions(): Map<String, PetDimensionScores> {
        dimsCache?.let { return it }
        return dimsMutex.withLock {
            dimsCache?.let { return it }
            val loaded = loadJson(DIMENSIONS_PATH) { root ->
                // 综合总分权重与形态行同文件同读（ADR-111 §4.4；缺字段 → null 兜底）。
                compositeWeightsCache = CompositeWeights.fromJson(root.getAsJsonObject("composite_weights"))
                root.getAsJsonArray("forms")?.mapNotNull { el ->
                    if (el.isJsonObject) PetDimensionScores.fromJson(el.asJsonObject) else null
                }
            } ?: emptyList()
            val map = loaded.associateBy { it.formUid }
            Log.d("LoyShowdown", "[PetDimensionScoresRepository] 形态评级 ${map.size} 条")
            dimsCache = map
            map
        }
    }

    /** 全技能评分表（skillId → 行）。 */
    suspend fun loadSkillScores(): Map<Long, SkillScore> {
        skillScoresCache?.let { return it }
        return skillsMutex.withLock {
            skillScoresCache?.let { return it }
            val list = loadJson(SKILL_SCORES_PATH) { root ->
                root.get("generated_at_unix")?.takeIf { !it.isJsonNull }?.asLong?.let {
                    skillScoresVersionCache = it.toString()
                }
                root.getAsJsonArray("skills")?.mapNotNull { el ->
                    if (el.isJsonObject) SkillScore.fromJson(el.asJsonObject) else null
                }
            } ?: emptyList()
            // 2026-12-25：评分表按协议 id 归一键（与技能缓存同口径）；同一技能新旧两行时
            // 优先保留本身即协议 id 的行（微型斥候 7070280 取 85 威力行评分，非旧行）。
            val chosen = LinkedHashMap<Long, Pair<SkillScore, Boolean>>()
            for (s in list) {
                val cid = SkillNameFixes.canonicalGameId(s.id.toInt()).toLong()
                if (cid <= 0L) continue
                val isProtocolRow = cid == s.id
                val existing = chosen[cid]
                if (existing == null || (isProtocolRow && !existing.second)) {
                    chosen[cid] = s.copy(id = cid) to isProtocolRow
                }
            }
            val map = chosen.mapValues { it.value.first }
            Log.d("LoyShowdown", "[PetDimensionScoresRepository] 技能评分 ${map.size} 条")
            skillScoresCache = map
            map
        }
    }

    /** 产物版本（loadSkillScores 后可用；ADR-115 seen_version 锚定源）。 */
    fun skillScoresVersion(): String? = skillScoresVersionCache

    /** 单形态行便捷查询（null = 无该形态数据）。 */
    suspend fun dimensionsOf(formUid: String?): PetDimensionScores? {
        if (formUid.isNullOrBlank()) return null
        return loadDimensions()[formUid]
    }

    /**
     * 综合总分权重（ADR-111 §4.4，2026-10-14 综合批次）：产物根 `composite_weights`。
     * null = 产物缺字段/加载失败 → 综合排序回落五维 composite（与 Web getCompositeWeights 同语义）。
     */
    suspend fun loadCompositeWeights(): CompositeWeights? {
        compositeWeightsCache?.let { return it }
        loadDimensions() // 确保产物已读入（权重与形态行同文件，读一次双得）
        return compositeWeightsCache
    }

    /** 读 assets JSON 并解析（顶层对象 {forms|skills: [...]}；失败返回 null）。 */
    private suspend fun <T> loadJson(
        path: String,
        parse: (com.google.gson.JsonObject) -> List<T>?,
    ): List<T>? = withContext(Dispatchers.IO) {
        try {
            val text = context.assets.open(path).use { it.bufferedReader(Charsets.UTF_8).readText() }
            val root = JsonParser.parseString(text).asJsonObject
            parse(root)
        } catch (e: Exception) {
            Log.w("LoyShowdown", "[PetDimensionScoresRepository] $path 加载失败（灰态兜底）: ${e.message}")
            null
        }
    }
}
