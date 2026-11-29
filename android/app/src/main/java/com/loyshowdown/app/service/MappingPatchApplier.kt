package com.loyshowdown.app.service

import android.util.Log
import com.loyshowdown.core.data.repository.PetRepository
import com.loyshowdown.core.data.repository.TeamRepository
import org.json.JSONArray
import org.json.JSONObject
import javax.inject.Inject
import javax.inject.Singleton

/**
 * 映射补丁即时应用器。
 *
 * 监听 WebSocket mapping_patch 消息，收到后即时更新本地映射表。
 * 即时生效：用户当前编辑的阵容立即可反向导出阵容码。
 *
 * 补丁格式：
 * ```json
 * {
 *   "type": "mapping_patch",
 *   "mapping_type": "skill",        // skill | pet
 *   "scenario": "unknown",          // unknown | wrong
 *   "name": "可爱",                  // 目标技能名/精灵名
 *   "old_game_id": 7999129,         // 旧 game_id（unknown 场景）
 *   "new_game_id": 7160350,         // 新 game_id
 *   "mapped_name": "炮米花A",       // 错误映射名（wrong 场景）
 *   "cleared_game_id": 7040650,     // 被清除的 game_id（wrong 场景）
 *   "pack_version": "2.0.20"        // 补丁版本（幂等去重）
 * }
 * ```
 *
 * ✅ 符合 L1-013（统一经 Rust Core 接口操作数据）
 */
@Singleton
internal class MappingPatchApplier @Inject constructor(
    private val petRepository: PetRepository,
    private val teamRepository: TeamRepository,
) {
    companion object {
        private const val TAG = "MappingPatchApplier"

        // ADR-063 D3：账本 key 移入 PetRepository（核心数据层），因 ensureSeedDb 覆盖
        // 种子库时需同源作废账本；此处仅引用，禁止复写字面量（L2-011）。
        private const val APPLIED_PATCHES_KEY = PetRepository.APPLIED_MAPPING_PATCHES_KEY
    }

    /** 补丁应用结果。 */
    enum class Outcome { APPLIED, SKIPPED, FAILED }

    data class ApplyResult(
        val outcome: Outcome,
        val packVersion: String? = null,
        val error: String? = null,
    )

    /** 应用收到的映射补丁。 */
    suspend fun applyPatch(patch: JSONObject): ApplyResult {
        val packVersion = patch.optString("pack_version", null)
        val mappingType = patch.optString("mapping_type", null)
        val newGameId = patch.optInt("new_game_id", -1)
        val scenario = patch.optString("scenario", "unknown")

        if (packVersion == null || mappingType == null || newGameId < 0) {
            return ApplyResult(Outcome.FAILED, error = "补丁字段缺失")
        }

        return try {
            // 1. 幂等检查
            if (isPatchApplied(packVersion)) {
                Log.d(TAG, "跳过已应用补丁: $packVersion")
                return ApplyResult(Outcome.SKIPPED, packVersion = packVersion)
            }

            // 2. 按 scenario + mappingType 分发
            when {
                mappingType == "skill" && scenario == "wrong" -> {
                    applySkillWrongPatch(patch)
                }
                mappingType == "skill" -> {
                    val oldGameId = patch.optInt("old_game_id", -1)
                    if (oldGameId >= 0) applySkillPatch(oldGameId, newGameId)
                }
                mappingType == "pet" -> {
                    val oldGameId = patch.optInt("old_game_id", -1)
                    if (oldGameId >= 0) applyPetPatch(oldGameId, newGameId)
                }
            }

            // 3. 记录已应用补丁
            recordAppliedPatch(packVersion)

            Log.d(TAG, "补丁已应用: type=$mappingType scenario=$scenario version=$packVersion")
            ApplyResult(Outcome.APPLIED, packVersion = packVersion)
        } catch (e: Exception) {
            Log.e(TAG, "补丁应用失败: $e")
            ApplyResult(Outcome.FAILED, packVersion = packVersion, error = e.message)
        }
    }

    /** 应用技能 ID 补丁（未知映射场景）。 */
    private suspend fun applySkillPatch(oldGameId: Int, newGameId: Int) {
        petRepository.updateSkillGameId(oldGameId, newGameId)
        Log.d(TAG, "技能映射已更新: $oldGameId → $newGameId")
    }

    /** 应用技能映射双向调整补丁（错误映射场景）。 */
    private suspend fun applySkillWrongPatch(patch: JSONObject) {
        val targetName = patch.optString("name", null)
        val mappedName = patch.optString("mapped_name", null)
        val clearedGameId = patch.optInt("cleared_game_id", -1)
        val newGameId = patch.optInt("new_game_id", -1)

        if (targetName == null || mappedName == null || clearedGameId < 0 || newGameId < 0) {
            throw IllegalArgumentException("错误映射补丁字段缺失")
        }

        petRepository.applyWrongMappingFix(
            targetName = targetName,
            mappedName = mappedName,
            newGameId = newGameId,
            clearedGameId = clearedGameId,
        )
        Log.d(TAG, "错误映射已修复: $targetName ← $newGameId, $mappedName → placeholder")
    }

    /** 应用精灵 ID 补丁。 */
    private suspend fun applyPetPatch(oldGameId: Int, newGameId: Int) {
        petRepository.updatePetGameId(oldGameId, newGameId)
        Log.d(TAG, "精灵映射已更新: $oldGameId → $newGameId")
    }

    /** 检查补丁是否已应用（幂等去重）。 */
    private suspend fun isPatchApplied(packVersion: String): Boolean {
        val applied = petRepository.getAppMeta(APPLIED_PATCHES_KEY)
        if (applied == null) return false
        return try {
            val versions = JSONObject(applied).optJSONArray("versions")
            (0 until versions.length()).any { versions.getString(it) == packVersion }
        } catch (_: Exception) { false }
    }

    /** 记录已应用补丁。 */
    private suspend fun recordAppliedPatch(packVersion: String) {
        val existing = petRepository.getAppMeta(APPLIED_PATCHES_KEY)
        val versions = mutableListOf(packVersion)
        if (existing != null) {
            try {
                val arr = JSONObject(existing).optJSONArray("versions")
                for (i in 0 until arr.length()) {
                    val v = arr.getString(i)
                    if (v != packVersion) versions.add(v)
                }
            } catch (_: Exception) { }
        }
        petRepository.setAppMeta(APPLIED_PATCHES_KEY, JSONObject().apply {
            put("versions", JSONArray(versions))
        }.toString())
    }
}