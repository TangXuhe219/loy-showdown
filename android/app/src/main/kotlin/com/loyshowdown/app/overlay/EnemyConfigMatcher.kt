package com.loyshowdown.app.overlay

import android.util.Log
import com.google.gson.JsonObject
import com.loyshowdown.core.data.api.FormationTemplateApi
import com.loyshowdown.core.data.constants.ServerConfig
import com.loyshowdown.core.data.model.getAsJsonArrayOrNull
import com.loyshowdown.core.data.model.getAsJsonObjectOrNull
import com.loyshowdown.core.data.model.getBooleanOr
import com.loyshowdown.core.data.model.getIntOr
import com.loyshowdown.core.data.model.getStringOrEmpty
import com.loyshowdown.core.data.model.getStringOrNull
import com.loyshowdown.core.data.repository.PetRepository
import com.loyshowdown.feature.battleui.LineupRecognitionViewModel
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.async
import kotlinx.coroutines.awaitAll
import kotlinx.coroutines.coroutineScope
import kotlinx.coroutines.withContext

/**
 * 敌方数据匹配器（2026-08-26 · 阵容广场配置聚合）。
 *
 * 悬浮助手战斗引擎敌方数据来源：优先「阵容广场玩家上传的阵容」自动匹配，
 * 不依赖手动补全。两级匹配（实施规范《悬浮战斗助手_敌方数据匹配》§2）：
 *
 * - **L1 整队匹配**：按敌方全部 formUid 调 `POST /formation-templates/match`，
 *   取 usage_count 最高的模板，整队套用 `team_snapshot.members[]` 配置；
 *   模板缺失的精灵降级 L2。
 * - **L2 单精灵匹配**：调 `POST /formation-templates/match-pet-config`，
 *   按 pet_form_uid 聚合广场近期（30 天）最高频配置，取 top1。
 * - **兜底（G5，2026-09-04）**：L1/L2 全失败或空结果的精灵，按「该精灵常见配置」
 *   预填（读技能库 [PetRepository.skillsForForm] 前 4 作为技能名，其余走默认结构），
 *   来源标记 [EnemyConfigSource.FALLBACK]——引擎从此带技能演算，不再裸种族值直传。
 *
 * 识别 formId 与快照 pet_form_uid 的关系：识别 formId = 数据库 PetForm.id（form_uid 字符串），
 * 快照 pet_form_uid 亦为 PetForm.id（同一键），因此 formId 可直接作为 match 入参，无需额外反查。
 *
 * ✅ 符合 L1-013（网络 IO 收敛 API 层）、L2-017（suspend + IO 线程）、
 * L1-015（L1 一次请求 + L2 并发，不重复扫库）
 */
class EnemyConfigMatcher(
    private val formationTemplateApi: FormationTemplateApi,
    private val petRepository: PetRepository,
    private val appContext: android.content.Context,
) {

    companion object {
        private const val TAG = "EnemyConfigMatcher"
        private const val MAX_L2_PARALLEL = 6

        /** G5 预填技能数上限（取技能库前 4，与引擎默认「技能池前 4」档位一致）。 */
        private const val FALLBACK_SKILL_COUNT = 4
    }

    /**
     * 匹配敌方配置（索引 → 配置；与 [enemyPets] 列表索引对齐）。
     *
     * @param enemyPets 敌方识别结果（formId 非空才参与匹配）
     * @return 匹配成功的精灵索引 → [EnemyPetConfig]；L1/L2 均失败的精灵按
     *         G5 预填 FALLBACK 配置（读技能库前 4），不再空置
     */
    suspend fun matchEnemyConfigs(
        enemyPets: List<LineupRecognitionViewModel.RecognizedPet>,
    ): Map<Int, EnemyPetConfig> = withContext(Dispatchers.IO) {
        val matched = mutableMapOf<Int, EnemyPetConfig>()
        // 仅 formId 非空的精灵参与匹配（未知形态无法反查）
        val candidates = enemyPets.mapIndexed { i, pet ->
            i to (pet.formId.takeIf { it.isNotBlank() } ?: "")
        }.filter { it.second.isNotEmpty() }
        if (candidates.isEmpty()) return@withContext emptyMap()

        // ── L1 整队匹配（一次请求） ──
        val l1Matched = matchByTemplate(candidates)
        matched.putAll(l1Matched)

        // ── L2 单精灵匹配（并发，单精灵失败不影响其他） ──
        val remaining = candidates.filter { it.first !in matched }
        if (remaining.isNotEmpty()) {
            val l2 = coroutineScope {
                remaining.map { (index, uid) ->
                    async { index to matchSinglePet(uid) }
                }.awaitAll()
            }
            l2.forEach { (index, config) -> config?.let { matched[index] = it } }
        }

        // ── G5 兜底预填：仍未命中的精灵按常见配置（技能库前 4）预填 ──
        val fallbackCandidates = candidates.filter { it.first !in matched }
        if (fallbackCandidates.isNotEmpty()) {
            val fallbacks = coroutineScope {
                fallbackCandidates.map { (index, uid) ->
                    async { index to buildFallbackConfig(uid) }
                }.awaitAll()
            }
            fallbacks.forEach { (index, config) ->
                config?.let {
                    matched[index] = it
                    Log.i(
                        TAG,
                        "G5 未匹配预填：槽$index formUid=$it.petFormUid " +
                            "技能=${it.skillNames.joinToString("/")}（FALLBACK，读技能库前 $FALLBACK_SKILL_COUNT）",
                    )
                }
            }
        }

        // M2 2-5（Z-6 ② · ADR-044 D6）：「无配置」与 FALLBACK 分离计数显式声明，
        // 禁止以「看起来匹配完成」掩盖敌方配置不完整（完整收口含 L1/L2 命中补齐，归 M3）。
        val unmatchedCount = candidates.count { it.first !in matched }
        Log.i(
            TAG,
            "敌方配置匹配完成：${matched.size}/${candidates.size} 只命中 " +
                "(L1=${matched.count { it.value.source == EnemyConfigSource.TEMPLATE_L1 }}，" +
                " L2=${matched.count { it.value.source == EnemyConfigSource.SINGLE_L2 }}，" +
                " FALLBACK=${matched.count { it.value.source == EnemyConfigSource.FALLBACK }}，" +
                " 无配置=$unmatchedCount)",
        )
        matched
    }

    /**
     * 单精灵「广场常见配置」查询（L2 only，无 G5 兜底）。
     *
     * 用途（2026-09-11 · 首发面板修正槽配装来源）：面板中被用户手动改选的精灵槽，
     * 配装一律以**阵容广场**该精灵的常见配置（`match-pet-config` top1）带入；
     * 广场无数据（服务端空/请求失败）返回 null → 调用方按「无配置」处理
     * （引擎走技能池前 4 + 种族值），**不做 G5 预填**——该槽是用户显式指定，
     * 不应被「未匹配兜底」伪装成有配置。
     *
     * 与 [matchEnemyConfigs] 的区别：后者是整队自动匹配（含 G5 兜底），本方法是
     * 单槽显式查询（无兜底），语义不同故独立导出。
     */
    suspend fun matchSinglePetConfig(petFormUid: String): EnemyPetConfig? {
        if (petFormUid.isBlank()) return null
        return withContext(Dispatchers.IO) { matchSinglePet(petFormUid) }
    }

    /**
     * G5 未匹配预填（2026-09-04）：读技能库前 [FALLBACK_SKILL_COUNT] 作为技能名，
     * 其余默认结构（性格空、个体值全 0 → 引擎按种族值演算 + 技能真实）。
     *
     * 失败（技能库反查异常/无数据）返回 null：宁可让该精灵缺配置（引擎技能池兜底），
     * 不产出带空技能名的 FALLBACK（避免覆盖引擎自身技能池回退）。
     */
    private suspend fun buildFallbackConfig(petFormUid: String): EnemyPetConfig? {
        val skills = try {
            petRepository.skillsForForm(petFormUid)
        } catch (e: Exception) {
            Log.w(TAG, "G5 技能库反查失败 petFormUid=$petFormUid: ${e.message}")
            null
        }
        // G5→ADR-093（2026-10-10）：PVP 使用率参考携带序 top-4（同分威力降序→名称升序）
        // 优先于「技能库前 4」；参考零命中回退原口径。性格/天分同批按「常见配装」预填。
        val usage = com.loyshowdown.core.data.service.TrainingReferenceIndex
            .skillUsage(appContext, petFormUid, null)
        val skillNames = skills?.let { list ->
            if (usage != null && list.any { (usage[it.id] ?: 0) > 0 }) {
                list.sortedWith(
                    compareByDescending<com.loyshowdown.core.data.model.Skill> { usage[it.id] ?: 0 }
                        .thenByDescending { it.power }
                        .thenBy { it.name },
                ).take(FALLBACK_SKILL_COUNT).map { it.name }
            } else {
                list.map { it.name }.take(FALLBACK_SKILL_COUNT)
            }
        }
        val hints = com.loyshowdown.core.data.service.TrainingReferenceIndex
            .buildHints(appContext, petFormUid, null)
        val ivs = IntArray(6)
        hints?.talentStats?.forEach { key ->
            when (key) {
                "hp" -> ivs[0] = 60
                "attack" -> ivs[1] = 60
                "magic_attack" -> ivs[2] = 60
                "defense" -> ivs[3] = 60
                "magic_defense" -> ivs[4] = 60
                "speed" -> ivs[5] = 60
            }
        }
        val natureName = hints?.let { h ->
            val n = h.natureName
            val up = h.natureUp
            val down = h.natureDown
            if (!n.isNullOrEmpty() && up != null && down != null) {
                com.loyshowdown.core.data.service.TrainingReferenceIndex
                    .natureStorageString(n, up, down)
            } else ""
        } ?: ""
        if (skillNames.isNullOrEmpty()) {
            // M2 2-5（Z-6 ② · ADR-044 D6）：技能库空/反查失败均显式告警，禁止静默
            // 返回空配置——「FALLBACK（读库前 4）」与「完全无配置」两种口径分离，
            // 该槽将完全无配置（引擎走裸种族值 + 技能池兜底）。
            Log.w(
                TAG,
                "G5 技能库无可用技能（完全无配置）petFormUid=$petFormUid：" +
                    "该槽引擎走裸种族值+技能池兜底，敌方配置不完整",
            )
            return null
        }
        return EnemyPetConfig(
            petFormUid = petFormUid,
            natureName = natureName,
            ivs = ivs,
            skillNames = skillNames,
            bloodlineType = null,
            bloodlineElement = null,
            ivDerived = true,
            source = EnemyConfigSource.FALLBACK,
        )
    }

    // ── L1：整队模板匹配 ──────────────────────────────────────

    private suspend fun matchByTemplate(
        candidates: List<Pair<Int, String>>,
    ): Map<Int, EnemyPetConfig> {
        val formUids = candidates.map { it.second }
        return try {
            val body = JsonObject().apply {
                add("form_uids", com.google.gson.JsonArray().apply {
                    formUids.forEach { add(it) }
                })
                addProperty("pack_family_id", ServerConfig.PACK_FAMILY_ID)
            }
            val resp = formationTemplateApi.matchTemplates(body)
            if (!resp.isSuccessful || resp.body() == null) return emptyMap()

            // ADR-251 D9：服务端只回组成级聚合 forms[]（无单条队伍快照/身份）。
            val forms = resp.body()!!.getAsJsonArrayOrNull("forms") ?: return emptyMap()
            val formByUid = forms.mapNotNull { e ->
                val obj = e.takeIf { it.isJsonObject }?.asJsonObject ?: return@mapNotNull null
                val uid = obj.getStringOrEmpty("form_uid")
                if (uid.isEmpty()) null else uid to obj
            }.toMap()
            buildMap {
                candidates.forEach { (index, uid) ->
                    formByUid[uid]?.let { put(index, buildEnemyConfig(uid, it, EnemyConfigSource.TEMPLATE_L1)) }
                }
            }
        } catch (e: Exception) {
            Log.w(TAG, "L1 整队匹配失败: $e")
            emptyMap()
        }
    }

    // ── L2：单精灵高频配置聚合 ─────────────────────────────────

    private suspend fun matchSinglePet(petFormUid: String): EnemyPetConfig? {
        return try {
            val body = JsonObject().apply {
                addProperty("pet_form_uid", petFormUid)
                addProperty("pack_family_id", ServerConfig.PACK_FAMILY_ID)
            }
            val resp = formationTemplateApi.matchPetConfig(body)
            if (!resp.isSuccessful || resp.body() == null) return null
            val configs = resp.body()!!.getAsJsonArrayOrNull("configs") ?: return null
            if (configs.size() == 0) return null
            // 服务端已按 sample_count 降序，取 top1
            val top = configs.get(0).asJsonObject
            buildEnemyConfig(petFormUid, top, EnemyConfigSource.SINGLE_L2)
        } catch (e: Exception) {
            Log.w(TAG, "L2 单精灵匹配失败 petFormUid=$petFormUid: $e")
            null
        }
    }

    // ── 配置解析（纯函数已抽到文件顶层，便于单测；见 [buildEnemyConfig]）────
}

/** `iv_values` 六维键序（与 [EnemyPetConfig.ivs] 同序）。 */
private val IV_VALUE_KEYS = listOf("hp", "attack", "magic_attack", "defense", "magic_defense", "speed")

/**
 * 从快照成员 / 聚合响应构建 [EnemyPetConfig]（纯函数，可脱离 Android/网络单测）。
 *
 * 响应字段（服务端契约见实施规范 §3.2）：
 * - `iv_values`：六维精确值（新数据）；缺失时按 `iv_boosted_stats` 推导 60/0；
 *   **对象存在但缺任一键**（0 填）= 部分推导，强制 `ivDerived = true`（ADR-514 P1 复核：
 *   缺键 0 填不得被当作精确预设 seed，L1-019）。只置标志，不改数组内容与下游物化行为；
 * - `skill_names`：可能携带技能（已排序）
 * - `bloodline_type/element`：血脉
 */
internal fun buildEnemyConfig(
    petFormUid: String,
    json: JsonObject,
    source: EnemyConfigSource,
): EnemyPetConfig {
    val boosted = json.getAsJsonArrayOrNull("iv_boosted_stats")
        ?.mapNotNull { if (it.isJsonPrimitive) it.asString else null }
        .orEmpty()
    val ivObject = json.getAsJsonObjectOrNull("iv_values")
    val ivMissingKeys = json.has("iv_values") && (
        ivObject == null || IV_VALUE_KEYS.any { key ->
            !ivObject.has(key) || ivObject.get(key).isJsonNull
        }
        )
    val ivDerived = ivMissingKeys || json.getBooleanOr("iv_derived", !json.has("iv_values"))
    val ivs = if (json.has("iv_values")) {
        parseIvValues(ivObject)
    } else {
        deriveIvValues(boosted)
    }
    val skillNames = json.getAsJsonArrayOrNull("skill_names")
        ?.mapNotNull { if (it.isJsonPrimitive) it.asString else null }
        .orEmpty()
    return EnemyPetConfig(
        petFormUid = petFormUid,
        natureName = json.getStringOrEmpty("nature_name"),
        ivs = ivs,
        skillNames = skillNames,
        bloodlineType = json.getStringOrNull("bloodline_type"),
        bloodlineElement = json.getStringOrNull("bloodline_element"),
        ivDerived = ivDerived,
        source = source,
    )
}

/** 解析精确六维个体值对象 {hp, attack, magic_attack, defense, magic_defense, speed}。 */
private fun parseIvValues(obj: JsonObject?): IntArray {
    if (obj == null) return IntArray(6)
    return intArrayOf(
        obj.getIntOr("hp", 0),
        obj.getIntOr("attack", 0),
        obj.getIntOr("magic_attack", 0),
        obj.getIntOr("defense", 0),
        obj.getIntOr("magic_defense", 0),
        obj.getIntOr("speed", 0),
    )
}

/** 老数据回退：iv_boosted_stats 中文属性名 → 对应项 60 其余 0。 */
private fun deriveIvValues(boosted: List<String>): IntArray {
    val mapping = listOf(
        "生命" to 0, "物攻" to 1, "魔攻" to 2,
        "物防" to 3, "魔防" to 4, "速度" to 5,
    )
    val ivs = IntArray(6)
    mapping.forEach { (zh, idx) -> if (boosted.contains(zh)) ivs[idx] = 60 }
    return ivs
}
