package com.loyshowdown.feature.battleui

import android.app.Application
import android.content.Context
import javax.inject.Inject
import javax.inject.Singleton
import org.json.JSONArray
import org.json.JSONObject

/**
 * 3v3 选秀「上次配队」持久化（用户 2026-10-26 拍板：一键代入上次配队，方便反复测试同一队）。
 *
 * 与 Web `utils/draftTeamMemory.ts` 同口径（JSON 结构保持一致，便于将来跨端同步）：
 * `{version, updatedAt, picks:[{familyKey, formUid, name, config:{nature, ivs, bloodline,
 * ballType, skills}}], ban:{familyKey}, magicId}`。
 *
 * 身份口径（CORR-RECOG 系教训）：familyKey 优先（`familyId` 空串回退 `uid:<formUid>`，
 * 与 [com.loyshowdown.core.data.model.ChainFinalForms.chainKeyOf] 同源），复用时回图鉴
 * 精确解析；解析不到按「失效」处理，禁止按名猜（name 只用于提示文案）。
 *
 * 校验：version=1 / 恰好 3 只 / familyKey 唯一 / 配置字段类型合法；任一不符 → 整份丢弃
 * （L1-019：不让「看起来能用」的脏快照流入选秀）。
 *
 * ✅ 符合 L1-008（存储键集中单点）、L1-019（失效显式化）、L2-017（同步轻量 IO）
 */
@Singleton
class DraftReuseStore @Inject constructor(
    private val application: Application,
) {

    /** 单只选秀配装快照 */
    data class PetMemory(
        /** 家族链键（familyId 优先，空串回退 uid:formUid） */
        val familyKey: String,
        /** 配置形态（formUid；复用时须属于 familyKey 对应家族） */
        val formUid: String,
        /** 展示名（仅提示文案；不参与身份匹配） */
        val name: String,
        val nature: String?,
        /** 自选天分维（选中项 IV 60；空 = 均衡满个体） */
        val ivKeys: Set<String>,
        val bloodline: String?,
        val skills: List<Int>,
        val ballType: String?,
    )

    /** 一次成型配队 */
    data class Memory(
        val picks: List<PetMemory>,
        val banFamilyKey: String?,
        val magicItemId: Int?,
        val updatedAt: Long,
    )

    /** 读取上次成型配队（无记录/结构不符/存储异常 → null） */
    fun load(): Memory? {
        val raw = prefs().getString(KEY_MEMORY, null) ?: return null
        return runCatching { parse(raw) }.getOrNull()
    }

    /** 写入上次成型配队（存储失败静默：只失去复用便利，不阻断选秀） */
    fun save(memory: Memory) {
        runCatching {
            prefs().edit().putString(KEY_MEMORY, encode(memory)).apply()
        }
    }

    fun clear() {
        runCatching { prefs().edit().remove(KEY_MEMORY).apply() }
    }

    private fun prefs() = application.getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE)

    private fun encode(memory: Memory): String {
        val picks = JSONArray()
        memory.picks.forEach { p ->
            val ivs = JSONObject()
            p.ivKeys.forEach { ivs.put(it, 60) }
            picks.put(
                JSONObject().apply {
                    put("familyKey", p.familyKey)
                    put("formUid", p.formUid)
                    put("name", p.name)
                    put(
                        "config",
                        JSONObject().apply {
                            put("nature", p.nature ?: JSONObject.NULL)
                            put("ivs", ivs)
                            put("bloodline", p.bloodline ?: JSONObject.NULL)
                            put("ballType", p.ballType ?: JSONObject.NULL)
                            put("skills", JSONArray(p.skills))
                        },
                    )
                },
            )
        }
        val root = JSONObject().apply {
            put("version", 1)
            put("updatedAt", memory.updatedAt)
            put("picks", picks)
            put(
                "ban",
                memory.banFamilyKey?.let { JSONObject().put("familyKey", it) } ?: JSONObject.NULL,
            )
            put("magicId", memory.magicItemId ?: JSONObject.NULL)
        }
        return root.toString()
    }

    private fun parse(raw: String): Memory? {
        val root = JSONObject(raw)
        if (root.optInt("version", -1) != 1) return null
        val picksJson = root.optJSONArray("picks") ?: return null
        if (picksJson.length() != 3) return null

        val picks = ArrayList<PetMemory>(3)
        for (i in 0 until picksJson.length()) {
            val p = picksJson.optJSONObject(i) ?: return null
            val familyKey = p.optString("familyKey", "")
            if (familyKey.isBlank()) return null
            val formUid = p.optString("formUid", "")
            if (formUid.isBlank()) return null
            val cfg = p.optJSONObject("config") ?: return null
            val skillsJson = cfg.optJSONArray("skills") ?: return null
            val skills = ArrayList<Int>(skillsJson.length())
            for (s in 0 until skillsJson.length()) {
                val id = skillsJson.optInt(s, -1)
                if (id < 0) return null
                skills.add(id)
            }
            val ivsJson = cfg.optJSONObject("ivs")
            val ivKeys = LinkedHashSet<String>()
            if (ivsJson != null) {
                ivsJson.keys().forEach { key ->
                    if (ivsJson.optInt(key, 0) > 0) ivKeys.add(key)
                }
            }
            picks.add(
                PetMemory(
                    familyKey = familyKey,
                    formUid = formUid,
                    name = p.optString("name", ""),
                    nature = if (cfg.isNull("nature")) null else cfg.optString("nature", "").ifBlank { null },
                    ivKeys = ivKeys,
                    bloodline = if (cfg.isNull("bloodline")) null else cfg.optString("bloodline", "").ifBlank { null },
                    skills = skills,
                    ballType = if (cfg.isNull("ballType")) null else cfg.optString("ballType", "").ifBlank { null },
                ),
            )
        }
        if (picks.map { it.familyKey }.distinct().size != picks.size) return null

        val ban = root.optJSONObject("ban")?.optString("familyKey", "")?.ifBlank { null }
        val magicId = if (root.isNull("magicId")) null else root.optInt("magicId", -1).takeIf { it > 0 }
        return Memory(
            picks = picks,
            banFamilyKey = ban,
            magicItemId = magicId,
            updatedAt = root.optLong("updatedAt", 0L),
        )
    }

    companion object {
        private const val PREFS_NAME = "draft_reuse_store"
        private const val KEY_MEMORY = "draft.last_team_v1"
    }
}
