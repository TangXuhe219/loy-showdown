package com.loyshowdown.core.data.service

import android.content.Context
import org.json.JSONObject
import java.io.File

/**
 * wiki「培养参考」使用率索引（ADR-093 · 对方技假设口径中间层，2026-10-10）。
 *
 * 数据 = `assets/seed_data/training_reference.json`（与 Web 端同源，
 * `tools/fetch_bwiki_training_reference.py` 从 BWIKI Module:Pets/data/TrainingReference
 * 采集）。样本口径：每形态×场景 10000 样本池，skill 计数 = 携带该技能的样本数
 * （携带率 = count/10000）；talent ≈ 3/样本（天分加点项）。近似性质与收敛路径见
 * 快照 source 块 / 数据债 DBT-DATA-024：第三方聚合样本（段位与版本混合），仅做对手
 * 假设参考；本地实战 pet-builds 样本充分后 live 口径优先；**禁止回填用户槽位养成**
 * （CORR-LINEUP-003 四项不预置红线）。
 *
 * 提供两组消费面（与 Web `data/trainingReference.ts` 同口径）：
 * - [skillUsage]：PVP 技能携带计数（对方技参考档排序用）；
 * - [buildHints]：常见配装提示 = pvp 众数性格（升/降维）+ 天分 top-3（各 IV 60，
 *   与 template_resolver「3 项 60」同构）——引擎对方侧实证按「常见配装」计算
 *   （ADR-093 二批，2026-10-10 用户拍板）。
 *
 * 形态查找兜底：form_uid → pet_name（Android PetForm 无 form 级 game id，不走 gid）。
 * 只读索引，进程内缓存一次。
 */
object TrainingReferenceIndex {
    private const val ASSET_PATH = "seed_data/training_reference.json"

    /** 热更缓存相对 filesDir 的路径（ADR-207；与 assets 同构，唯一差异是来源）。 */
    private const val HOTFIX_REL_PATH = "seed_cache/training_reference.json"

    /** 常见配装提示（引擎维键 snake_case：hp/attack/magic_attack/defense/magic_defense/speed） */
    data class BuildHints(
        /** 众数性格中文名（存储格式「名称 升+ 降-」用） */
        val natureName: String?,
        val natureUp: String?,
        val natureDown: String?,
        val talentStats: List<String>,
    )

    /** 展示行（图鉴详情-配置 Tab「培养参考」分区）：share = count / 10000 样本；
     *  detail 仅性格维度有值（「物攻↑ / 物防↓」加减维备注，labels.nature.detail）。 */
    data class UsageRow(val id: Int, val name: String, val count: Int, val share: Double, val detail: String? = null)

    /** 单场景展示数据 */
    data class SceneData(
        val sample: Int,
        val skills: List<UsageRow>,
        val natures: List<UsageRow>,
        val talents: List<UsageRow>,
        val bloods: List<UsageRow>,
    )

    /** 单形态展示数据（label = 精灵名（形态名）） */
    data class FormData(
        val key: String,
        val label: String,
        val pvp: SceneData?,
        val world: SceneData?,
    )

    @Volatile
    private var loaded = false
    private var skillByUid: Map<String, Map<Int, Int>> = emptyMap()
    private var skillByName: Map<String, Map<Int, Int>> = emptyMap()
    private var hintsByUid: Map<String, BuildHints> = emptyMap()
    private var hintsByName: Map<String, BuildHints> = emptyMap()
    private var displayForms: List<FormData> = emptyList()
    private var displayFormsByKey: Map<String, FormData> = emptyMap()
    private var formGidByUid: Map<String, String> = emptyMap()
    private var formGidByName: Map<String, String> = emptyMap()

    /** 培养参考展示数据（按 label 排序，全形态；历史消费面工具-数据子页已下线，保留作调试清单）。 */
    @Synchronized
    fun forms(context: Context): List<FormData> {
        ensureLoaded(context.applicationContext)
        return displayForms
    }

    /**
     * 图鉴详情-配置 Tab「培养参考」分区取数（2026-10-14 自工具-数据子页迁入后新增）：
     * 按当前形态定位（form_uid → pet_name 两级兜底，Android PetForm 无 form 级 game id 不走 gid）。
     * 无参考数据 → null（UI 整个分区自隐藏）。
     */
    @Synchronized
    fun formDataFor(context: Context, formUid: String?, petName: String?): FormData? {
        ensureLoaded(context.applicationContext)
        if (!loaded) return null
        val gid = formUid?.let { formGidByUid[it] } ?: petName?.let { formGidByName[it] }
        return gid?.let { displayFormsByKey[it] }
    }

    /**
     * PVP 技能携带计数（game_skill_id → 携带样本数）。
     * 文件缺失 / 形态未命中 / 该形态无 PVP 样本 → null（调用方回退图鉴威力口径）。
     */
    @Synchronized
    fun skillUsage(context: Context, formUid: String?, petName: String?): Map<Int, Int>? {
        ensureLoaded(context.applicationContext)
        if (!loaded) return null
        val hit = formUid?.let { skillByUid[it] } ?: petName?.let { skillByName[it] }
        return hit?.takeIf { it.isNotEmpty() }
    }

    /** PVP 常见配装提示（众数性格 + 天分 top-3）；无参考数据 → null（保守基准回退）。 */
    @Synchronized
    fun buildHints(context: Context, formUid: String?, petName: String?): BuildHints? {
        ensureLoaded(context.applicationContext)
        if (!loaded) return null
        return formUid?.let { hintsByUid[it] } ?: petName?.let { hintsByName[it] }
    }

    private fun ensureLoaded(app: Context) {
        if (loaded) return
        runCatching {
            // ADR-207：热更缓存优先（TrainingReferenceUpdater 落盘），无则回退 APK assets。
            val text = readHotfix(app) ?: app.assets.open(ASSET_PATH).use { it.bufferedReader().readText() }
            val root = JSONObject(text)
            val forms = root.optJSONObject("forms") ?: JSONObject()
            val natureDetail = labelDetails(root, "nature", "detail")
            val natureNameById = labelDetails(root, "nature", "name")
            val talentName = labelDetails(root, "talent", "name")
            skillByUid = indexSkills(root.optJSONObject("by_form_uid"), forms)
            skillByName = indexSkills(root.optJSONObject("by_pet_name"), forms)
            hintsByUid = indexHints(root.optJSONObject("by_form_uid"), forms, natureDetail, natureNameById, talentName)
            hintsByName = indexHints(root.optJSONObject("by_pet_name"), forms, natureDetail, natureNameById, talentName)
            displayForms = parseDisplayForms(root, forms, natureDetail)
            displayFormsByKey = displayForms.associateBy { it.key }
            formGidByUid = aliasToGid(root.optJSONObject("by_form_uid"))
            formGidByName = aliasToGid(root.optJSONObject("by_pet_name"))
        }.onFailure {
            android.util.Log.w("TrainingReference", "培养参考数据加载失败（回退图鉴口径）: $it")
        }
        loaded = true
    }

    /** 热更缓存文件（ADR-207；TrainingReferenceUpdater 唯一写入口）。 */
    fun hotfixFile(context: Context): File = File(context.filesDir, HOTFIX_REL_PATH)

    /**
     * 读 Hotfix 缓存：不存在/解析失败返回 null（调用方回退 assets）。
     * 结构闸：必须有非空 forms，防半截写入污染消费面。
     */
    private fun readHotfix(app: Context): String? = runCatching {
        val file = hotfixFile(app)
        if (!file.isFile) return@runCatching null
        val text = file.readText()
        val forms = JSONObject(text).optJSONObject("forms") ?: return@runCatching null
        if (forms.length() == 0) return@runCatching null
        text
    }.getOrNull()

    /**
     * 丢弃已加载索引（ADR-207：热更落盘后调用；下一次取数重新加载，缓存优先）。
     * 与 [loaded] 置 false 同时清空派生表，避免半套状态泄漏。
     */
    @Synchronized
    fun invalidate() {
        loaded = false
        skillByUid = emptyMap()
        skillByName = emptyMap()
        hintsByUid = emptyMap()
        hintsByName = emptyMap()
        displayForms = emptyList()
        displayFormsByKey = emptyMap()
        formGidByUid = emptyMap()
        formGidByName = emptyMap()
    }

    private fun labelDetails(root: JSONObject, dim: String, field: String): Map<Int, String> {
        val out = mutableMapOf<Int, String>()
        val obj = root.optJSONObject("labels")?.optJSONObject(dim) ?: return out
        for (key in obj.keys()) {
            val id = key.toIntOrNull() ?: continue
            out[id] = obj.optJSONObject(key)?.optString(field).orEmpty()
        }
        return out
    }

    /** alias(gid key) → gid 反查表（by_form_uid / by_pet_name 两张）。 */
    private fun aliasToGid(alias: JSONObject?): Map<String, String> {
        if (alias == null) return emptyMap()
        val out = mutableMapOf<String, String>()
        for (key in alias.keys()) out[key] = alias.optString(key, "")
        return out
    }

    /** forms/gid 展示数据（label = ours.pet_name（form_name），回退 wiki_name；性格行带 detail 备注）。 */
    private fun parseDisplayForms(root: JSONObject, forms: JSONObject, natureDetail: Map<Int, String>): List<FormData> {
        val out = mutableListOf<FormData>()
        for (key in forms.keys()) {
            val entry = forms.optJSONObject(key) ?: continue
            val ours = entry.optJSONObject("ours")
            val petName = ours?.optString("pet_name").orEmpty()
            val formName = ours?.optString("form_name").orEmpty()
            val label = when {
                petName.isNotEmpty() && formName.isNotEmpty() -> "$petName（$formName）"
                petName.isNotEmpty() -> petName
                else -> entry.optString("wiki_name").ifEmpty { key }
            }
            val scenes = entry.optJSONObject("scenes") ?: JSONObject()
            out.add(
                FormData(
                    key = key,
                    label = label,
                    pvp = parseScene(scenes.optJSONObject("pvp"), natureDetail),
                    world = parseScene(scenes.optJSONObject("world"), natureDetail),
                ),
            )
        }
        return out.sortedBy { it.label }
    }

    private fun parseScene(scene: JSONObject?, natureDetail: Map<Int, String>): SceneData? {
        if (scene == null) return null
        fun rows(dim: String): List<UsageRow> {
            val arr = scene.optJSONArray(dim) ?: return emptyList()
            val out = mutableListOf<UsageRow>()
            for (i in 0 until arr.length()) {
                val item = arr.optJSONObject(i) ?: continue
                val id = item.optInt("id")
                out.add(
                    UsageRow(
                        id = id,
                        name = item.optString("name"),
                        count = item.optInt("count"),
                        share = item.optDouble("share"),
                        detail = if (dim == "natures") natureDetail[id]?.takeIf { it.isNotEmpty() } else null,
                    ),
                )
            }
            return out
        }
        return SceneData(
            sample = scene.optInt("sample"),
            skills = rows("skills"),
            natures = rows("natures"),
            talents = rows("talents"),
            bloods = rows("bloods"),
        )
    }

    /** alias(gid key) → 形态技能计数表；只收 pvp 场景（对方技假设口径的消费面） */
    private fun indexSkills(alias: JSONObject?, forms: JSONObject): Map<String, Map<Int, Int>> {
        if (alias == null) return emptyMap()
        val out = mutableMapOf<String, Map<Int, Int>>()
        for (key in alias.keys()) {
            val skills = pvpArray(alias.optString(key, ""), forms, "skills") ?: continue
            val counts = mutableMapOf<Int, Int>()
            for (i in 0 until skills.length()) {
                val item = skills.optJSONObject(i) ?: continue
                val id = item.optInt("id", Int.MIN_VALUE)
                if (id != Int.MIN_VALUE) counts[id] = item.optInt("count", 0)
            }
            if (counts.isNotEmpty()) out[key] = counts
        }
        return out
    }

    /** alias(gid key) → 常见配装提示（众数性格 + 天分 top-3；解析失败跳过该形态） */
    private fun indexHints(
        alias: JSONObject?,
        forms: JSONObject,
        natureDetail: Map<Int, String>,
        natureNameById: Map<Int, String>,
        talentName: Map<Int, String>,
    ): Map<String, BuildHints> {
        if (alias == null) return emptyMap()
        val out = mutableMapOf<String, BuildHints>()
        for (key in alias.keys()) {
            val gid = alias.optString(key, "")
            val natures = pvpArray(gid, forms, "natures")
            val talents = pvpArray(gid, forms, "talents")
            if (natures == null && talents == null) continue

            var up: String? = null
            var down: String? = null
            var name: String? = null
            val modeNature = natures?.optJSONObject(0)
            if (modeNature != null) {
                val natureId = modeNature.optInt("id", Int.MIN_VALUE)
                name = natureNameById[natureId]?.takeIf { it.isNotEmpty() }
                val detail = natureDetail[natureId].orEmpty()
                for (part in detail.split('/')) {
                    val token = part.trim()
                    val label = token.trim('↑', '↓')
                    val stat = STAT_KEY_BY_LABEL[label] ?: continue
                    if (token.contains('↑') && up == null) up = stat
                    if (token.contains('↓') && down == null) down = stat
                }
            }
            val talentStats = mutableListOf<String>()
            if (talents != null) {
                for (i in 0 until minOf(3, talents.length())) {
                    val item = talents.optJSONObject(i) ?: continue
                    val label = talentName[item.optInt("id", Int.MIN_VALUE)] ?: continue
                    val stat = STAT_KEY_BY_LABEL[label] ?: continue
                    if (!talentStats.contains(stat)) talentStats.add(stat)
                }
            }
            if (up == null && down == null && talentStats.isEmpty()) continue
            out[key] = BuildHints(name, up, down, talentStats)
        }
        return out
    }

    private fun pvpArray(gid: String, forms: JSONObject, dim: String) =
        forms.optJSONObject(gid)
            ?.optJSONObject("scenes")?.optJSONObject("pvp")
            ?.optJSONArray(dim)

    private val STAT_KEY_BY_LABEL = mapOf(
        "生命" to "hp",
        "物攻" to "attack",
        "魔攻" to "magic_attack",
        "物防" to "defense",
        "魔防" to "magic_defense",
        "速度" to "speed",
    )

    /** 中文属性名 → 引擎维键（B4-3 wiki 兜底层性格 up/down 映射用；未知 label 返回 null）。 */
    fun statKeyOfLabel(label: String?): String? = label?.let { STAT_KEY_BY_LABEL[it] }

    private val LABEL_BY_STAT_KEY = STAT_KEY_BY_LABEL.entries.associate { (k, v) -> v to k }

    /** 性格存储串（功能格式「莽撞 速度+ 魔防-」，对齐 Web natureStorageString / NATURE_OPTIONS）。 */
    fun natureStorageString(name: String, up: String, down: String): String {
        val upLabel = LABEL_BY_STAT_KEY[up]
        val downLabel = LABEL_BY_STAT_KEY[down]
        return listOfNotNull(
            name,
            upLabel?.let { "$it+" },
            downLabel?.let { "$it-" },
        ).joinToString(" ")
    }
}
