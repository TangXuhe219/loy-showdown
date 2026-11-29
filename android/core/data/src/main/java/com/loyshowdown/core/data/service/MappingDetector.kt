package com.loyshowdown.core.data.service

import android.util.Log
import com.google.gson.JsonParser
import com.loyshowdown.core.data.api.MappingReportApi
import com.loyshowdown.core.data.model.DecodedLineup
import com.loyshowdown.core.data.model.RANDOM_SKILL_GAME_ID
import com.loyshowdown.core.data.model.UnknownMappingReport
import com.loyshowdown.core.data.model.UnknownMappingType
import com.loyshowdown.core.data.model.hashLineupCode
import com.loyshowdown.core.data.model.parsePetCommentEntries
import com.loyshowdown.core.data.model.parseSkillNamesFromComment
import com.loyshowdown.core.data.repository.PetRepository
import javax.inject.Inject
import javax.inject.Singleton

/**
 * 映射检测器 —— 检测阵容码中的未知映射和错误映射。
 *
 * 核心逻辑：
 * 1. 解码阵容码 → DecodedLineup（含 game_id 列表）
 * 2. 解析备注 → petName → [skillName] 映射
 * 3. 遍历每个 game_skill_id，查本地 game_skill_id_maps
 *    - 未命中 → UnknownMappingReport(type=skill, mappedSkillName=null)
 *    - 命中但 mappedSkillName ≠ 备注期望名 → UnknownMappingReport(type=skill, mappedSkillName=错误名)
 * 4. 遍历每个 game_base_conf_id，查本地 game_pet_id_maps
 *    - 未命中 → UnknownMappingReport(type=pet)
 *
 * ✅ 符合 L1-013（统一经 Rust Core 接口查询映射表）
 */
@Singleton
class MappingDetector @Inject constructor(
    private val petRepository: PetRepository,
    private val mappingReportApi: MappingReportApi,
) {
    companion object {
        private const val TAG = "MappingDetector"
    }

    // ── 映射手动更正（ADR-057）：global+active 清单内存层（启动拉取 + 导入消费） ──

    /** 手动更正目标（服务端 global 权威映射；uid 为权威库业务键） */
    data class CorrectionTarget(val formUid: String?, val skillUid: String?, val name: String)

    /** 清单内存表：game_id → 目标（pet 与 skill 分域，game id 空间不同不冲突） */
    private val petCorrections = java.util.concurrent.ConcurrentHashMap<Int, CorrectionTarget>()
    private val skillCorrections = java.util.concurrent.ConcurrentHashMap<Int, CorrectionTarget>()

    // ── ADR-066：分级生效（mine）/ 争议（disputed）/ 冲突询问 ──

    /** 争议中的 game id（`"type:gameId"`）：D3 降级后**不采用任何映射**（回退按名兜底 + 询问）。 */
    private val disputedKeys = java.util.concurrent.ConcurrentHashMap.newKeySet<String>()

    /** 本人票（登录时 `mine` 返回）：`"type:gameId"` → 我的目标与时间戳。 */
    private val mineVotes = java.util.concurrent.ConcurrentHashMap<String, MineVote>()

    /** 全局清单行的 `updated_at`：`"type:gameId"` → 时间串（比较「我的票是否更新更晚」）。 */
    private val globalUpdatedAt = java.util.concurrent.ConcurrentHashMap<String, String>()

    /** 本人票（ADR-066 D1 分级生效）。 */
    data class MineVote(
        val targetUid: String,
        val name: String,
        val updatedAt: String,
        val status: String,
    )

    /** 冲突询问信息（ADR-066 D1/D4）：我的票与现行生效映射目标不同。 */
    data class CorrectionConflict(
        val mineName: String,
        val mineUid: String,
        val effectiveName: String,
    )

    private fun key(type: String, gameId: Int) = "$type:$gameId"

    /**
     * 应用 WS `mapping_correction` 消息（ADR-066：晋升 / **争议降级**实时生效）。
     *
     * `status='disputed'` → 停用该 game id 的映射并登记争议；其余按类型写入更正层。
     * 非契约形状返回 false（未升级服务端不会发新字段，旧行为不变）。
     */
    fun applyCorrectionMessage(msg: com.google.gson.JsonObject): Boolean {
        val type = msg.get("mapping_type")?.asString ?: "skill"
        val gameId = msg.get("old_game_id")?.asInt ?: return false
        val k = key(type, gameId)
        // 2026-10-27「首条即全局 + 后来者竞争」：服务端已无有效票 → 撤下该映射
        if (msg.get("status")?.asString == "removed") {
            disputedKeys.remove(k)
            globalUpdatedAt.remove(k)
            if (type == "pet") petCorrections.remove(gameId) else skillCorrections.remove(gameId)
            return true
        }
        val name = msg.get("target_name")?.asString ?: ""
        val formUid = msg.get("target_form_uid")?.takeIf { !it.isJsonNull }?.asString
        val skillUid = msg.get("target_skill_uid")?.takeIf { !it.isJsonNull }?.asString
        // LWW 版本比较：乱序旧消息不得覆盖更新版本
        msg.get("updated_at")?.takeIf { !it.isJsonNull }?.asString?.let { at ->
            val known = globalUpdatedAt[k]
            if (known != null && at < known) return false
            globalUpdatedAt[k] = at
        }
        disputedKeys.remove(k)
        return when (type) {
            "pet" -> formUid?.let { petCorrections[gameId] = CorrectionTarget(it, null, name); true } ?: false
            else -> skillUid?.let { skillCorrections[gameId] = CorrectionTarget(null, it, name); true } ?: false
        }
    }

    /**
     * 启动拉取 global+active 更正清单（失败静默保留现状；对齐 Web fetchCorrectionSnapshot）。
     * 返回是否拉取成功（诊断/测试用）。
     */
    suspend fun refreshCorrections(token: String? = null): Boolean {
        return try {
            val response = mappingReportApi.listCorrections(token)
            if (!response.isSuccessful) {
                Log.w(TAG, "更正清单拉取失败: HTTP ${response.code()}")
                return false
            }
            val root = response.body() ?: return false
            val array = root.getAsJsonArray("corrections") ?: return false
            petCorrections.clear()
            skillCorrections.clear()
            disputedKeys.clear()
            mineVotes.clear()
            globalUpdatedAt.clear()
            for (item in array) {
                val obj = item.asJsonObject
                val gameId = obj.get("game_id")?.asInt ?: continue
                val name = obj.get("target_name")?.asString ?: ""
                val formUid = obj.get("target_form_uid")?.takeIf { !it.isJsonNull }?.asString
                val skillUid = obj.get("target_skill_uid")?.takeIf { !it.isJsonNull }?.asString
                val type = obj.get("correction_type")?.asString
                obj.get("updated_at")?.takeIf { !it.isJsonNull }?.asString?.let {
                    globalUpdatedAt[key(type ?: "skill", gameId)] = it
                }
                when (type) {
                    "pet" -> formUid?.let { petCorrections[gameId] = CorrectionTarget(it, null, name) }
                    "skill" -> skillUid?.let { skillCorrections[gameId] = CorrectionTarget(null, it, name) }
                }
            }
            // ADR-066 D1 分级生效：登录时叠加本人票——同目标直接生效（不打扰）；我的票更新更晚
            // （= 已就裁决过冲突）也生效；否则保留全局值（由导入侧生成冲突询问）。
            root.getAsJsonArray("mine")?.forEach { item ->
                val obj = item.asJsonObject
                val gameId = obj.get("game_id")?.asInt ?: return@forEach
                val type = obj.get("correction_type")?.asString ?: return@forEach
                val uid = (obj.get("target_form_uid") ?: obj.get("target_skill_uid"))
                    ?.takeIf { !it.isJsonNull }?.asString ?: return@forEach
                val status = obj.get("status")?.asString ?: "active"
                val updatedAt = obj.get("updated_at")?.asString ?: ""
                val name = obj.get("target_name")?.asString ?: ""
                val k = key(type, gameId)
                if (status != "active" && status != "disputed") return@forEach // disabled（已撤销）不生效
                mineVotes[k] = MineVote(uid, name, updatedAt, status)
                if (status == "disputed") {
                    // 2026-10-27：与现行全局相左 —— 只登记（导入侧生成询问行），**不撤下全局**。
                    disputedKeys.add(k)
                    return@forEach
                }
                val effectiveUid =
                    if (type == "pet") petCorrections[gameId]?.formUid else skillCorrections[gameId]?.skillUid
                val globalAt = globalUpdatedAt[k] ?: ""
                // 全局为准（服务端 LWW 已按最新票裁定）；仅当全局缺失（被撤下）时用本人票兜底。
                if (globalAt.isEmpty() && effectiveUid == null) {
                    if (type == "pet") petCorrections[gameId] = CorrectionTarget(uid, null, name)
                    else skillCorrections[gameId] = CorrectionTarget(null, uid, name)
                }
            }
            Log.i(
                TAG,
                "更正清单已拉取：pet=${petCorrections.size} skill=${skillCorrections.size} " +
                    "mine=${mineVotes.size} disputed=${disputedKeys.size}",
            )
            true
        } catch (e: Exception) {
            Log.w(TAG, "更正清单拉取异常（静默）: ${e.message}")
            false
        }
    }

    /** 阵容码导入消费：baseConfId 的更正目标 form_uid（未命中 / 争议中 null）。 */
    fun correctedPetFormUid(baseConfId: Int): String? {
        // 2026-10-27：disputed 只表示「本人票与全局相左」，全局仍有效，不再阻断消费。
        return petCorrections[baseConfId]?.formUid
    }

    /** 阵容码导入消费：game_skill_id 的更正目标 skill_uid（未命中 / 争议中 null）。 */
    fun correctedSkillUid(gameSkillId: Int): String? {
        return skillCorrections[gameSkillId]?.skillUid
    }

    /** ADR-066 D3：该 game id 是否处于争议中（导入侧据此回退 + 生成询问行）。 */
    fun isDisputed(type: String, gameId: Int): Boolean = disputedKeys.contains(key(type, gameId))

    /**
     * ADR-066 D1/D4：冲突询问判定——本人票与现行生效映射**目标不同**时返回非空。
     *
     * 返回非空 = 导入侧应生成询问行（保持映射 / 采用备注 / 手动指定），不静默取一方。
     */
    fun conflictOf(type: String, gameId: Int): CorrectionConflict? {
        val mine = mineVotes[key(type, gameId)] ?: return null
        val effective = if (type == "pet") petCorrections[gameId] else skillCorrections[gameId]
        val effectiveUid = if (type == "pet") effective?.formUid else effective?.skillUid
        if (effectiveUid == null || effectiveUid == mine.targetUid) return null
        return CorrectionConflict(mine.name, mine.targetUid, effective?.name ?: "")
    }

    /**
     * 上报一条用户手动更正（ADR-057；失败静默）。
     * 服务端按 (correction_type, game_id, owner) 幂等 upsert；≥3 登录账号指认同目标自动晋升全局。
     */
    suspend fun reportCorrection(
        correctionType: String,
        gameId: Int,
        targetFormUid: String?,
        targetSkillUid: String?,
        targetName: String,
        lineupHash: String?,
        token: String? = null,
        evidenceKind: String? = null,
    ): Long? {
        return try {
            val body = com.google.gson.JsonObject().apply {
                addProperty("correction_type", correctionType)
                addProperty("game_id", gameId)
                targetFormUid?.let { addProperty("target_form_uid", it) }
                targetSkillUid?.let { addProperty("target_skill_uid", it) }
                addProperty("target_name", targetName)
                lineupHash?.let { addProperty("source_lineup_hash", it) }
                // ADR-066 D2 证据分档（remark_exact = id 未命中 + 备注名精确命中；缺省 human_pick）
                evidenceKind?.let { addProperty("evidence_kind", it) }
            }
            val response = mappingReportApi.submitCorrection(body, token)
            if (!response.isSuccessful) {
                Log.w(TAG, "更正上报失败: HTTP ${response.code()}")
                null
            } else {
                response.body()?.get("correction_id")?.takeIf { !it.isJsonNull }?.asLong
            }
        } catch (e: Exception) {
            Log.w(TAG, "更正上报异常（静默吞掉）: ${e.message}")
            null
        }
    }

    /**
     * 撤销本人映射上报（ADR-066 D4）。
     *
     * @param correctionIds 服务端行 id（可空）
     * @param keys 按 `(correction_type, game_id)` 键撤销（本次导入自动票用；与 ids 并集生效）
     */
    suspend fun revokeCorrections(
        correctionIds: List<Long>,
        keys: List<Pair<String, Int>>,
        token: String? = null,
    ): Int {
        if (correctionIds.isEmpty() && keys.isEmpty()) return 0
        return try {
            val body = com.google.gson.JsonObject().apply {
                add(
                    "correction_ids",
                    com.google.gson.JsonArray().apply { correctionIds.forEach { add(it) } },
                )
                add(
                    "items",
                    com.google.gson.JsonArray().apply {
                        keys.forEach { entry ->
                            add(
                                com.google.gson.JsonObject().apply {
                                    addProperty("correction_type", entry.first)
                                    addProperty("game_id", entry.second)
                                },
                            )
                        }
                    },
                )
            }
            val response = mappingReportApi.revokeCorrection(body, token)
            response.body()?.get("revoked")?.takeIf { !it.isJsonNull }?.asInt ?: 0
        } catch (e: Exception) {
            Log.w(TAG, "撤销更正异常（静默）: ${e.message}")
            0
        }
    }

    /** 验证信号条目（ADR-066 D6）。 */
    data class VerifyItem(
        val correctionType: String,
        val gameId: Int,
        val formUid: String? = null,
        val skillUid: String? = null,
    )

    /**
     * 批量验证信号（ADR-066 D6）：命中且备注名一致的映射累加 `verify_count` / 刷新
     * `last_verified_at`（管理端据此标 stale），**不影响映射内容与晋升**。单批上限 32。
     */
    suspend fun verifyCorrections(
        items: List<VerifyItem>,
        token: String? = null,
    ): Int {
        val batch = items.take(32)
        if (batch.isEmpty()) return 0
        return try {
            val body = com.google.gson.JsonObject().apply {
                add(
                    "items",
                    com.google.gson.JsonArray().apply {
                        batch.forEach { entry ->
                            add(
                                com.google.gson.JsonObject().apply {
                                    addProperty("correction_type", entry.correctionType)
                                    addProperty("game_id", entry.gameId)
                                    entry.formUid?.let { v -> addProperty("target_form_uid", v) }
                                    entry.skillUid?.let { v -> addProperty("target_skill_uid", v) }
                                },
                            )
                        }
                    },
                )
            }
            val response = mappingReportApi.verifyCorrections(body, token)
            response.body()?.get("verified")?.takeIf { !it.isJsonNull }?.asInt ?: 0
        } catch (e: Exception) {
            Log.w(TAG, "验证信号异常（静默）: ${e.message}")
            0
        }
    }

    /**
     * 检测结果。
     *
     * @param reports 待上报的映射问题列表（空 = 无问题）。
     * @param lineupHash 阵容码哈希（用于上报追溯）。
     */
    data class DetectionResult(
        val reports: List<UnknownMappingReport>,
        val lineupHash: String,
    )

    /**
     * 对解码后的阵容码执行映射检测。
     *
     * @param fullCode 原始阵容码完整文本（含备注，用于解析技能名和计算哈希）。
     * @param decoded 解码后的阵容数据。
     * @param reporterAccountId 上报者账号 ID（可空，匿名上报）。
     * @param clientVersion 客户端版本（可空）。
     * @return 检测结果（含待上报列表 + 阵容码哈希）。
     */
    suspend fun detect(
        fullCode: String,
        decoded: DecodedLineup,
        reporterAccountId: String? = null,
        clientVersion: String? = null,
    ): DetectionResult {
        val reports = mutableListOf<UnknownMappingReport>()
        val lineupHash = hashLineupCode(fullCode)
        val comments = parseSkillNamesFromComment(fullCode)
        // 备注按出场顺序（不去重）按位取名——indexOf 在同名多形态（CORR-RECOG-003
        // 4×同精灵）下会全部命中首位置；对齐 Web parsePetCommentEntries（2026-09-21）。
        val petCommentEntries = parsePetCommentEntries(fullCode)
        // 备注行只对真实精灵书写（随机位注释行无 {} 不入备注），
        // 故备注下标只对非随机精灵递增，防随机位之后的精灵备注整体错位
        var realPetIndex = -1

        for (pet in decoded.pets) {
            // 随机精灵位（baseConfId=10000+unit_type 哨兵）不参与未知映射检测：
            // 占位 ID 无本地映射属正常语义，上报不可修复只会污染管理端（对齐 Web 2026-09-21）。
            if (pet.isRandom) continue
            realPetIndex += 1
            // 检测精灵映射
            val petName = petCommentEntries.getOrNull(realPetIndex)?.first
            if (!isPetMappedLocally(pet.baseConfId)) {
                reports.add(
                    UnknownMappingReport(
                        type = UnknownMappingType.PET,
                        gameId = pet.baseConfId,
                        skillName = null,
                        mappedSkillName = null,
                        petName = petName,
                        pokedexNo = null,
                        source = "lineup_code",
                        reporterAccountId = reporterAccountId,
                        clientVersion = clientVersion,
                        lineupHash = lineupHash,
                    )
                )
            }

            // 检测技能映射
            for (skillId in pet.skillIds) {
                if (skillId == 0 || skillId == RANDOM_SKILL_GAME_ID) continue // 空槽位/随机哨兵跳过
                val expectedName = null // 需要从备注按位置匹配
                checkSkillMapping(skillId, expectedName, petName, lineupHash,
                    reporterAccountId, clientVersion, reports)
            }
        }

        // 按备注名匹配技能映射（更精确）
        detectSkillMappingsFromComments(decoded, comments, lineupHash,
            reporterAccountId, clientVersion, reports)

        return DetectionResult(reports = reports, lineupHash = lineupHash)
    }

    /**
     * 从备注解析结果检测技能映射。
     * 遍历每只精灵的备注技能名列表，与解码的 skillIds 按位置对比。
     */
    private suspend fun detectSkillMappingsFromComments(
        decoded: DecodedLineup,
        comments: Map<String, List<String>>,
        lineupHash: String,
        reporterAccountId: String?,
        clientVersion: String?,
        reports: MutableList<UnknownMappingReport>,
    ) {
        var petIndex = 0
        for ((petName, skillNames) in comments) {
            // 跳过随机精灵位（占位符不检测），保持备注 ↔ 非随机精灵按位对齐
            while (petIndex < decoded.pets.size && decoded.pets[petIndex].isRandom) petIndex++
            val pet = decoded.pets.getOrNull(petIndex) ?: break
            petIndex++
            for ((slotIdx, expectedName) in skillNames.withIndex()) {
                val skillId = pet.skillIds.getOrNull(slotIdx) ?: break
                if (skillId == 0 || skillId == RANDOM_SKILL_GAME_ID) continue // 空槽位/随机哨兵跳过
                checkSkillMapping(skillId, expectedName, petName, lineupHash,
                    reporterAccountId, clientVersion, reports)
            }
        }
    }

    /**
     * 检测单个技能映射。
     *
     * @param skillId 游戏技能 ID。
     * @param expectedName 备注中期望的技能名（null = 无备注信息）。
     * @param petName 所属精灵名。
     */
    private suspend fun checkSkillMapping(
        skillId: Int,
        expectedName: String?,
        petName: String?,
        lineupHash: String,
        reporterAccountId: String?,
        clientVersion: String?,
        reports: MutableList<UnknownMappingReport>,
    ) {
        val localSkill = petRepository.getSkillByGameId(skillId)
        if (localSkill == null) {
            // 未知映射
            reports.add(
                UnknownMappingReport(
                    type = UnknownMappingType.SKILL,
                    gameId = skillId,
                    skillName = expectedName,
                    mappedSkillName = null,
                    petName = petName,
                    pokedexNo = null,
                    source = "lineup_code",
                    reporterAccountId = reporterAccountId,
                    clientVersion = clientVersion,
                    lineupHash = lineupHash,
                )
            )
        } else if (expectedName != null && !fuzzyMatchSkillName(localSkill.name, expectedName)) {
            // 名字不符：按「备注名在本地库是否存在」分流（ADR-066 D5）
            // - 存在另一个目标 ⇒ 错配候选（wrong_target，走校正/询问）
            // - 本地库无此名 ⇒ 判「本地名过时 / 游戏改名」（name_stale：只留线索、不动映射）
            val byNameExists = petRepository.findSkillByName(expectedName) != null
            reports.add(
                UnknownMappingReport(
                    type = UnknownMappingType.SKILL,
                    gameId = skillId,
                    skillName = expectedName,
                    mappedSkillName = localSkill.name,
                    petName = petName,
                    pokedexNo = null,
                    source = "lineup_code",
                    reporterAccountId = reporterAccountId,
                    clientVersion = clientVersion,
                    lineupHash = lineupHash,
                    reportKind = if (byNameExists) "wrong_target" else "name_stale",
                    mappedUid = localSkill.skillUid,
                )
            )
        }
    }

    /**
     * 静默上报单个映射问题（失败不抛异常）。
     */
    suspend fun reportMapping(report: UnknownMappingReport) {
        try {
            val response = mappingReportApi.reportMapping(
                body = report.toJson(),
                token = null,
            )
            if (!response.isSuccessful) {
                Log.w(TAG, "上报失败: HTTP ${response.code()}")
            }
        } catch (e: Exception) {
            Log.w(TAG, "上报异常（静默吞掉）: ${e.message}")
        }
    }

    /** 检查 game_base_conf_id 是否在本地 game_pet_id_maps 中有映射。 */
    private suspend fun isPetMappedLocally(baseConfId: Int): Boolean {
        return petRepository.getPetByGameId(baseConfId) != null
    }

    /**
     * 模糊匹配技能名（去除空格、标点、大小写后比较）。
     * 用于应对游戏内技能名与本地数据中技能名的微小差异。
     */
    private fun fuzzyMatchSkillName(localName: String, expectedName: String): Boolean {
        val normalize = { s: String ->
            s.replace(Regex("[\\s,、，。；;：:！!？?（）()【】\\[\\]「」]"), "")
                .lowercase()
        }
        return normalize(localName) == normalize(expectedName)
    }
}
