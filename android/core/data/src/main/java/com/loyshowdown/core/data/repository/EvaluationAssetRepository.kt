package com.loyshowdown.core.data.repository

import android.content.Context
import android.util.Log
import com.google.gson.JsonArray
import com.google.gson.JsonObject
import com.google.gson.JsonParser
import com.loyshowdown.core.data.model.EvaluationAsset
import com.loyshowdown.core.data.model.EvaluationAttackDimension
import com.loyshowdown.core.data.model.getAsJsonObjectOrNull
import com.loyshowdown.core.data.model.getBooleanOr
import com.loyshowdown.core.data.model.getDoubleOr
import com.loyshowdown.core.data.model.getIntOr
import com.loyshowdown.core.data.model.getStringOrEmpty
import com.loyshowdown.core.data.model.getStringOrNull
import dagger.hilt.android.qualifiers.ApplicationContext
import javax.inject.Inject
import javax.inject.Singleton
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock
import kotlinx.coroutines.withContext

/**
 * 精灵综合评价仓库 —— 从 APK 内置 assets 加载评价结果（对齐 Flutter rootBundle.loadString）。
 *
 * 实际实现效果（2026-08-21；2026-10-14 综合评价引擎化重建改造）：
 * - **优先**读取 v2 引擎产物 `assets/seed_data/evaluation_engine_ranking.json`
 *   （build.gradle.kts assets.srcDir("../../assets") 打包项目根 assets 目录 → seed_data/
 *   位于 assets 根下；由 `cargo run -p data-pipeline --bin pet_rating_gen` 生成，
 *   ADR-111 §4.2 双轴分池公式，全量 621 形态），映射到 [EvaluationAsset]（UI 不改）：
 *   物攻/魔攻分 = 轴内百分位 pct（null=该轴无伤害 → **-1 排序垫底语义**，对齐 Web
 *   evaluationCatalog v2 映射）；物防/魔防耐久分 = 生存回合全形态池百分位；
 *   速度分 = 全形态池百分位、速度值 = 标准配置速度值（60 级/IV60/中性）；
 *   solo 逐回合 turns / 最优性格 / 队友维度随旧口径退役（空/恒 null）。
 * - v2 缺失/解析失败 → 回落旧文件 `assets/data/evaluation_results.json`（退役 Dart
 *   黑盒快照，592/621 形态；PetEvaluation.toJson() 数组），行为不变。
 * - v2 结果按产物 `fingerprint` 进程内缓存（命中跳重算，对齐 Web 端指纹缓存 /
 *   realMatchup 的 matchupCache 指纹制）；APK assets 不可变，指纹同安装内恒定。
 * - 加载失败抛 [EvaluationAssetException]，UI 展示空态/错误兜底
 *
 * ✅ 符合 L1-013（IO 收敛 Repository）、L1-003（百分位只在 Rust 算，此处仅映射）、
 *    L2-017（Dispatchers.IO）
 */
@Singleton
class EvaluationAssetRepository @Inject constructor(
    @ApplicationContext private val context: Context,
) {

    class EvaluationAssetException(message: String, cause: Throwable? = null) : Exception(message, cause)

    companion object {
        /** 旧产物 assets 内路径（assets.srcDir 为项目根 assets 目录，故 data/ 位于根下）。 */
        private const val ASSET_PATH = "data/evaluation_results.json"

        /** v2 引擎产物 assets 内路径（seed_data 随种子数据分发）。 */
        private const val ENGINE_ASSET_PATH = "seed_data/evaluation_engine_ranking.json"
    }

    /** v2 指纹缓存（fingerprint → 映射结果；命中跳解析/映射/去重重算）。 */
    private val engineMutex = Mutex()
    private var engineFingerprint: String? = null
    private var engineCache: List<EvaluationAsset>? = null

    /**
     * 加载全部评价数据（v2 引擎产物优先 → 旧产物兜底）。
     */
    suspend fun loadAll(): List<EvaluationAsset> = withContext(Dispatchers.IO) {
        loadEngineAll()?.let { return@withContext it }
        Log.w("LoyShowdown", "[EvaluationAssetRepository] v2 引擎产物缺失/解析失败，回落 $ASSET_PATH（退役 Dart 快照口径）")
        loadLegacyAll()
    }

    /**
     * v2 引擎产物解析（缺文件/解析失败返回 null → 调用方走旧产物兜底，不抛异常）。
     */
    private suspend fun loadEngineAll(): List<EvaluationAsset>? {
        val raw = try {
            context.assets.open(ENGINE_ASSET_PATH).use { input ->
                input.bufferedReader(Charsets.UTF_8).readText()
            }
        } catch (e: Exception) {
            Log.w("LoyShowdown", "[EvaluationAssetRepository] v2 读取失败: $e")
            return null
        }
        val root = try {
            JsonParser.parseString(raw).asJsonObject
        } catch (e: Exception) {
            Log.w("LoyShowdown", "[EvaluationAssetRepository] v2 JSON 解析失败: $e")
            return null
        }
        val fingerprint = root.getStringOrNull("fingerprint").orEmpty()
        val entries = root.getAsJsonArray("entries") ?: return null
        if (fingerprint.isEmpty()) return null

        engineMutex.withLock {
            val cached = engineCache
            if (cached != null && engineFingerprint == fingerprint) {
                // 指纹命中：跳过解析/映射/去重重算（对齐 Web 端指纹缓存语义）。
                return cached
            }
            val mapped = entries.mapNotNull { element ->
                if (element.isJsonObject) fromEngineEntry(element.asJsonObject) else null
            }
            // 与 Web evaluationCatalog 同语义：按 petName|formName 去重，保留物攻+魔攻总分更高者。
            val deduped = mapped
                .groupBy { "${it.petName}|${it.formName}" }
                .map { (_, group) ->
                    group.maxByOrNull { it.physicalAttack.soloFinalScore + it.magicAttack.soloFinalScore }!!
                }
            engineFingerprint = fingerprint
            engineCache = deduped
            Log.d("LoyShowdown", "[EvaluationAssetRepository] v2 评价 ${deduped.size} 条（指纹 $fingerprint）")
            return deduped
        }
    }

    /**
     * v2 条目 → [EvaluationAsset]（字段映射，口径来源 ADR-111 §4.2；对齐 Web
     * `evaluationCatalog.fromEngineEntry`）：
     * - 攻击分 = 轴内百分位 pct，null（该轴伤害 0）→ -1（对应维度排序垫底语义）；
     *   solo 原始分 = 轴内 top3 伤害均值 damage；
     * - 耐久分 = 生存回合全形态池百分位 pct；
     * - 速度分 = 全形态池百分位 pct，速度值 = speed.value；
     * - solo turns / best_nature / with_teammate 随旧口径退役（空/恒 null）。
     */
    private fun fromEngineEntry(json: JsonObject): EvaluationAsset? {
        val formUid = json.getStringOrNull("form_uid").orEmpty()
        if (formUid.isEmpty()) return null
        val speed = json.getAsJsonObjectOrNull("speed")
        val physical = json.getAsJsonObjectOrNull("physical_attack")
        val magic = json.getAsJsonObjectOrNull("magic_attack")
        val physDur = json.getAsJsonObjectOrNull("physical_durability")
        val magicDur = json.getAsJsonObjectOrNull("magic_durability")
        // pct 为 null（该轴无伤害/字段缺失）→ -1：对应维度排序垫底语义（getDoubleOr 吃 JSON null）。
        fun axisScore(dim: JsonObject?): Double = dim?.getDoubleOr("pct", -1.0) ?: -1.0
        fun axisDamage(dim: JsonObject?): Double = dim?.getDoubleOr("damage", 0.0) ?: 0.0
        return EvaluationAsset(
            petName = json.getStringOrEmpty("pet_name"),
            formName = json.getStringOrEmpty("form_name"),
            pokedexNo = json.getIntOr("pokedex_no", 0),
            isHighestStage = json.getBooleanOr("is_highest_stage", false),
            speedValue = speed?.getIntOr("value", 0) ?: 0,
            speedScore = speed?.getDoubleOr("pct", -1.0) ?: -1.0,
            physicalAttackScore = axisScore(physical),
            magicAttackScore = axisScore(magic),
            physicalDurabilityScore = physDur?.getDoubleOr("pct", -1.0) ?: -1.0,
            magicDurabilityScore = magicDur?.getDoubleOr("pct", -1.0) ?: -1.0,
            physicalAttack = EvaluationAttackDimension(soloFinalScore = axisDamage(physical)),
            magicAttack = EvaluationAttackDimension(soloFinalScore = axisDamage(magic)),
            physicalTeammateNote = null,
            magicTeammateNote = null,
        )
    }

    /**
     * 旧产物解析（退役 Dart 快照链路，行为不变：JSON 数组 → [EvaluationAsset.fromJson]）。
     */
    private suspend fun loadLegacyAll(): List<EvaluationAsset> {
        Log.d("LoyShowdown", "[EvaluationAssetRepository.loadAll] path=$ASSET_PATH")
        try {
            val jsonStr = context.assets.open(ASSET_PATH).use { input ->
                input.bufferedReader(Charsets.UTF_8).readText()
            }
            val array: JsonArray = JsonParser.parseString(jsonStr).asJsonArray
            return array.mapNotNull { element ->
                if (element.isJsonObject) EvaluationAsset.fromJson(element.asJsonObject) else null
            }
        } catch (e: Exception) {
            Log.e("LoyShowdown", "[EvaluationAssetRepository] 加载失败: $e")
            throw EvaluationAssetException("评价数据加载失败: ${e.message}", e)
        }
    }

    /**
     * 按「形态身份」查找单条评价（详情页用，2026-10-31）。
     *
     * `pokedex_no` 是图鉴编号而非形态主键：同一编号下可有多条形态（v2 引擎产物实测
     * 「圣代甜甜」9 条口味形态共用 dex 236、「迪莫/圣光迪莫/…」5 条共用 dex 1），
     * 故详情必须按 (petName, formName) 精确定位，否则多形态会一律打开同编号首条
     * （症状：点 A 形态显示 B 形态的名称与评分）。
     *
     * @param pokedexNo 图鉴编号（仅 [petName] 为空时作兜底键，保留旧链接语义）
     * @param petName 精灵名；空串表示未知 → 走图鉴号兜底
     * @param formName 形态名；空串表示默认形态（与数据同口径，不视为「未指定」）
     */
    suspend fun findByFormIdentity(
        pokedexNo: Int,
        petName: String,
        formName: String,
    ): EvaluationAsset? = resolveEvaluation(loadAll(), pokedexNo, petName, formName)
}

/**
 * 形态身份解析（纯函数，可脱离 assets 独立单测）。
 *
 * 匹配优先级：
 * 1. (petName, formName) 精确命中——评价数据的去重键与 Web/端上行 key 同源，形态级唯一；
 *    实测 v2 产物 621 条与 `seed_rust.db.pet_forms` 的 (pet_name, form_name) 一一对应，覆盖率 100%；
 * 2. petName 为空 → 图鉴号首条（仅图鉴号入口的兼容语义，多形态不保证命中目标形态）；
 * 3. 其余（给了身份但命中不到）→ **null**，由 UI 展示「暂无评价数据」。
 *
 * 第 3 条为刻意收紧（L1-019）：名称不匹配时回落「同图鉴号首条」会把别的精灵/形态的
 * 五维评分静默当成目标精灵展示（点 A 看 B），属于必须暴露而非兜底的近似。
 */
internal fun resolveEvaluation(
    all: List<EvaluationAsset>,
    pokedexNo: Int,
    petName: String,
    formName: String,
): EvaluationAsset? {
    if (petName.isBlank()) return all.firstOrNull { it.pokedexNo == pokedexNo }
    return all.firstOrNull { it.petName == petName && it.formName == formName }
}
