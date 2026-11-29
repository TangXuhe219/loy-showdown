package com.loyshowdown.core.data.repository

import android.app.Application
import android.content.Context
import android.util.Log
import com.google.gson.JsonObject
import com.loyshowdown.core.data.constants.ServerConfig
import com.loyshowdown.core.data.model.PetBuild
import com.loyshowdown.core.data.model.PetForm
import com.loyshowdown.core.data.model.TeamMerge
import java.time.OffsetDateTime
import java.time.format.DateTimeFormatter
import javax.inject.Inject
import javax.inject.Singleton
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext
import org.json.JSONArray
import org.json.JSONObject

/**
 * 精灵配置云同步仓库（对齐 Flutter pet_build_sync_provider）。
 *
 * 实际实现效果（2026-08-25）：
 * 1. [uploadFull]：本地全量 PetBuild → SavedPetBuildSpec 列表 → POST /pet-builds/sync
 *    覆盖服务端，成功后清脏（逐条 saveSynced 重写）。
 * 2. [uploadIncremental]：本地 is_dirty=1 的配置 → upserts → POST /pet-builds/incremental
 *    （服务端 2026-08-25 补齐该端点，镜像 teams 增量契约）；成功后清脏。
 *    删除项暂未纳入增量（本地无删除 UID 追踪），由全量上传对账兜底。
 * 3. [fetchCloud]：GET /pet-builds → 解析云端 CloudPetBuild（SavedPetBuildSpec + updated_at）。
 * 4. [restoreToLocal]：云端列表 → 宽松映射回本地 PetBuild → 覆盖式写入 teams.db
 *    （先清空当前账号本地再逐个 saveSynced，对齐 Flutter「删全部 + 插云端」；
 *    pack_family_id / pack_version 与本地不匹配的云端配置跳过；写入不标脏避免回传）。
 *
 * SavedPetBuildSpec 构造约定（对齐 Flutter SavedPetBuildSpec.toJson 字段名）：
 * - pet_build_uid = 本地 PetBuild.id
 * - form_id 用本地 petFormId（form_uid 字符串）
 * - skill_ids 用技能名（与 Flutter 一致，技能名全局唯一）
 * - ball_type 真实上传（2026-08-25：并入主存储后取 PetBuild.ballType）
 * - pack_family_id / pack_version 复用 ServerConfig 常量（与队伍同步一致）
 *
 * 鉴权：复用 [AuthRepository.authedGet] / [AuthRepository.authedPost]
 * （401 自动 refresh 一次 + 服务端 message 提取），与 TeamSyncRepository 模式一致。
 *
 * 上次同步时间：持久化于 SharedPreferences key "pet_build_last_sync_at"（对齐任务要求）。
 *
 * ✅ 符合 L1-008（端点走 ServerConfig 常量）、L1-013（网络/DB 收敛在 Repository）
 * ✅ 符合 L2-017（suspend + Dispatchers.IO）
 */
@Singleton
class PetBuildSyncRepository @Inject constructor(
    private val application: Application,
    private val authRepository: AuthRepository,
    private val petRepository: PetRepository,
    private val petBuildRepository: PetBuildRepository,
) {

    /** 全量上传结果统计。 */
    data class UploadResult(
        val count: Int,
        val syncedAt: String,
    )

    /** 恢复结果统计。 */
    data class RestoreResult(
        val restored: Int,
        val skipped: Int,
    )

    /** 云端精灵配置记录（SavedPetBuildSpec + updated_at，对齐 Flutter CloudPetBuild）。 */
    data class CloudPetBuild(
        val petBuildUid: String,
        val formId: String,
        val skillNames: List<String>,
        val buildName: String?,
        val natureName: String?,
        val bloodline: String?,
        val ballType: String?,
        val ivHp: Int,
        val ivAttack: Int,
        val ivMagicAttack: Int,
        val ivDefense: Int,
        val ivMagicDefense: Int,
        val ivSpeed: Int,
        val tags: List<String>,
        val petName: String?,
        val formName: String?,
        /** 云端数据包族（恢复时与本地 PACK_FAMILY_ID 比对，不匹配跳过，对齐 Flutter 版本校验）。 */
        val packFamilyId: String?,
        /** 云端数据包版本（同上）。 */
        val packVersion: String?,
        /** 服务端最后写入时间（RFC3339；版本令牌兜底）。 */
        val updatedAt: String,
        /** 上传端写入的客户端修改时间（epoch 毫秒；spec.updated_at_ms，ADR-186 v1.1）。 */
        val clientUpdatedAt: Long? = null,
        /** 原游戏精灵 ID（跨端唯一的形态锚；旧实现恒 null ⇒ 只能名称兜底）。 */
        val gameBaseConfId: Int? = null,
        // 投稿字段（与队伍元数据同思路：跨端保真）
        val isShared: Boolean = false,
        val sharedBuildId: String? = null,
        val publishTitle: String = "",
        val publishDescription: String = "",
    )

    // ── 上次同步时间持久化（对齐 Flutter app_meta last_pet_build_sync_at）──

    private val prefs = application.getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE)

    /** 读取上次同步时间（ISO 字符串；null = 从未同步）。 */
    fun getLastSyncAt(): String? = prefs.getString(KEY_LAST_SYNC_AT, null)

    private fun setLastSyncAt(iso: String) {
        prefs.edit().putString(KEY_LAST_SYNC_AT, iso).apply()
        Log.i("LoyShowdown", "[PetBuildSyncRepository.setLastSyncAt] 记录同步时间: $iso")
    }

    // ── 全量上传 ──

    /**
     * 全量上传：本地全部 PetBuild → POST /pet-builds/sync（服务端覆盖式替换）。
     * 成功后逐条 saveSynced 清脏（is_dirty=0）并记录上次同步时间。未登录或网络失败抛异常。
     */
    suspend fun uploadFull(): UploadResult = withContext(Dispatchers.IO) {
        Log.i("LoyShowdown", "[PetBuildSyncRepository.uploadFull] 开始全量上传")
        val builds = petBuildRepository.getAll()
        Log.d("LoyShowdown", "[PetBuildSyncRepository.uploadFull] 配置数: count=${builds.size}")

        val body = JSONObject()
            .put("pet_builds", JSONArray().apply {
                builds.forEach { put(buildSpec(it)) }
            })

        val json = try {
            authRepository.authedPost(ServerConfig.PET_BUILDS_SYNC, body.toString())
        } catch (e: Exception) {
            Log.e("LoyShowdown", "[PetBuildSyncRepository.uploadFull] 上传异常: $e")
            throw e
        }

        // 全量覆盖成功后本地即云端镜像，全部清脏（saveSynced 不标脏重写）。
        builds.forEach { petBuildRepository.saveSynced(it) }

        val syncedAt = json.get("synced_at")?.takeIf { !it.isJsonNull }?.asString ?: nowIso()
        val count = json.get("count")?.takeIf { !it.isJsonNull }?.asInt ?: builds.size
        setLastSyncAt(syncedAt)
        Log.i("LoyShowdown", "[PetBuildSyncRepository.uploadFull] 上传结果: count=$count, syncedAt=$syncedAt")
        UploadResult(count = count, syncedAt = syncedAt)
    }

    // ── 增量上传 ──

    /**
     * 增量上传：仅 is_dirty=1 的配置 → upserts → POST /pet-builds/incremental。
     * 成功后逐条 saveSynced 清脏并记录同步时间。
     *
     * 删除项暂未纳入增量（本地 pet_builds 无删除 UID 追踪表，FfiPetBuild 未含），
     * 本地删除由全量上传（[uploadFull] 覆盖式替换）对账兜底。
     * 无待上传内容时直接返回 (0, 当前同步时间)。
     */
    suspend fun uploadIncremental(): UploadResult = withContext(Dispatchers.IO) {
        Log.i("LoyShowdown", "[PetBuildSyncRepository.uploadIncremental] 开始增量上传")
        val dirtyBuilds = petBuildRepository.getDirtyBuilds()
        Log.d("LoyShowdown", "[PetBuildSyncRepository.uploadIncremental] 脏配置数: count=${dirtyBuilds.size}")

        val body = JSONObject()
            .put("upserts", JSONArray().apply {
                dirtyBuilds.forEach { put(buildSpec(it)) }
            })
            .put("deletes", JSONArray())

        val json = try {
            authRepository.authedPost(ServerConfig.PET_BUILDS_INCREMENTAL, body.toString())
        } catch (e: Exception) {
            Log.e("LoyShowdown", "[PetBuildSyncRepository.uploadIncremental] 上传异常: $e")
            throw e
        }

        // 成功后清脏：逐条 saveSynced 重写（is_dirty=0；无独立 clear-all 端点，与全量路径一致）。
        dirtyBuilds.forEach { petBuildRepository.saveSynced(it) }

        val syncedAt = json.get("synced_at")?.takeIf { !it.isJsonNull }?.asString ?: nowIso()
        val count = json.get("upserted")?.takeIf { !it.isJsonNull }?.asInt ?: dirtyBuilds.size
        setLastSyncAt(syncedAt)
        Log.i("LoyShowdown", "[PetBuildSyncRepository.uploadIncremental] 上传结果: count=$count, syncedAt=$syncedAt")
        UploadResult(count = count, syncedAt = syncedAt)
    }

    // ── 拉取云端 ──

    /** 拉取云端精灵配置列表（仅解析，不写库）。未登录或网络失败抛异常。 */
    suspend fun fetchCloud(): List<CloudPetBuild> = withContext(Dispatchers.IO) {
        Log.i("LoyShowdown", "[PetBuildSyncRepository.fetchCloud] 开始拉取云端配置")
        val json = try {
            authRepository.authedGet(ServerConfig.PET_BUILDS_GET)
        } catch (e: Exception) {
            Log.e("LoyShowdown", "[PetBuildSyncRepository.fetchCloud] 拉取异常: $e")
            throw e
        }
        val builds = parseCloudBuilds(json)
        Log.d("LoyShowdown", "[PetBuildSyncRepository.fetchCloud] 返回数量: count=${builds.size}")
        builds
    }

    // ── 从云端恢复 ──

    /**
     * 恢复云端配置到本地：覆盖式写入（清空本地 → 宽松映射 → 逐个 save）。
     * 返回恢复统计；映射失败的配置跳过，不阻断整体恢复（对齐 Flutter 版本校验跳过语义）。
     */
    suspend fun restoreToLocal(): RestoreResult = withContext(Dispatchers.IO) {
        Log.i("LoyShowdown", "[PetBuildSyncRepository.restoreToLocal] 开始恢复云端配置到本地")
        // 种子库反查依赖 petRepository 缓存
        petRepository.initialize()

        val cloudBuilds = try {
            fetchCloud()
        } catch (e: Exception) {
            Log.e("LoyShowdown", "[PetBuildSyncRepository.restoreToLocal] 拉取云端配置异常: $e")
            throw e
        }
        Log.d("LoyShowdown", "[PetBuildSyncRepository.restoreToLocal] 云端配置数: count=${cloudBuilds.size}")

        // 种子库查询表：form_uid 反查 + petName 兜底 + 技能名 → id
        val allPets = petRepository.getAllPets()
        val skillIdByName = petRepository.getAllSkills()
            .associate { it.name to it.id }

        // 覆盖式：清空当前账号本地现有配置（对齐 Flutter「删本地全部 + 插云端」；
        // petBuildRepository.getAll() 已按账号可见性过滤，不会误删其他账号/离线数据）。
        petBuildRepository.getAll().forEach { petBuildRepository.delete(it.id) }

        var restored = 0
        var skipped = 0
        for (cloud in cloudBuilds) {
            // 数据包版本校验：与本地不匹配的云端配置跳过（对齐 Flutter 版本校验跳过语义）。
            val packOk = cloud.packFamilyId == null || cloud.packVersion == null ||
                (cloud.packFamilyId == ServerConfig.PACK_FAMILY_ID && cloud.packVersion == ServerConfig.PACK_VERSION)
            if (!packOk) {
                Log.w("LoyShowdown", "[PetBuildSyncRepository.restoreToLocal] pack 不匹配跳过: uid=${cloud.petBuildUid}, " +
                    "cloud=(${cloud.packFamilyId}/${cloud.packVersion}), local=(${ServerConfig.PACK_FAMILY_ID}/${ServerConfig.PACK_VERSION})")
                skipped++
                continue
            }
            val form = matchForm(cloud, allPets)
            if (form == null) {
                skipped++
                continue
            }
            // 恢复写入不标脏（saveSynced → is_dirty=0），避免刚恢复即被再次上传。
            petBuildRepository.saveSynced(cloud.toPetBuild(form, skillIdByName))
            restored++
        }

        // 记录同步时间：云端最后更新时间，云端为空时取当前时间（对齐 Flutter restorePetBuilds）
        val syncedAt = cloudBuilds.firstOrNull()?.updatedAt?.takeIf { it.isNotBlank() } ?: nowIso()
        setLastSyncAt(syncedAt)

        Log.i("LoyShowdown", "[PetBuildSyncRepository.restoreToLocal] 恢复结果: 成功=$restored, 跳过=$skipped")
        RestoreResult(restored = restored, skipped = skipped)
    }

    // ── 自动同步（ADR-186 v1.1）：拉取 → 合并 → 上传 ─────────────────────

    /** 一次自动同步的结果（诊断/UI 摘要）。 */
    data class SyncResult(
        val imported: Int,
        val updatedLocal: Int,
        val pushed: Int,
        val deletedRemote: Int,
        val deletedLocal: Int,
        val syncedAt: String,
    )

    /** 上次同步时的本机时钟（毫秒；判「本地自上次同步后是否改过」）。 */
    private var lastSyncLocalMs: Long
        get() = prefs.getLong(KEY_LAST_SYNC_LOCAL_MS, 0L)
        set(value) = prefs.edit().putLong(KEY_LAST_SYNC_LOCAL_MS, value).apply()

    /** 上次同步见过的最大的远端版本令牌（毫秒；判「云端是否变过」）。 */
    private var lastSyncRemoteMs: Long
        get() = prefs.getLong(KEY_LAST_SYNC_REMOTE_MS, 0L)
        set(value) = prefs.edit().putLong(KEY_LAST_SYNC_REMOTE_MS, value).apply()

    /**
     * **精灵配置自动同步入口**（与队伍同语义，ADR-186 v1.1）。
     *
     * 规则与 `TeamSyncRepository.syncNow` 完全一致（决策复用 `TeamMerge` 纯函数）：
     * 1. 云端有、本地无 ⇒ 导入（保留云端时间、不标脏）；
     * 2. 双方都有且云端自上次同步后变过 ⇒ 本地更新则保留本地（随后上传），否则云端覆盖；
     * 3. 云端无、本地有且本地自上次同步后未动过 ⇒ 跟随删除（不记删除上报）；
     * 4. 推送脏配置 + 删除 UID（`POST /pet-builds/incremental`）；
     * 5. 成功才更新水位与「最近同步」时间。
     *
     * 旧实现只有「全量覆盖恢复」与「只推增量」两条手动路径，既拉不回别端修改，
     * 删除也永远不传播（本地无墓碑）。
     */
    suspend fun syncNow(): SyncResult = withContext(Dispatchers.IO) {
        petBuildRepository.initialize()
        petRepository.initialize()
        if (!authRepository.isLoggedIn()) {
            Log.i("LoyShowdown", "[PetBuildSyncRepository.syncNow] 未登录，跳过")
            return@withContext SyncResult(0, 0, 0, 0, 0, getLastSyncAt().orEmpty())
        }
        Log.i("LoyShowdown", "[PetBuildSyncRepository.syncNow] 开始自动同步")
        val cloud = fetchCloud()
        val allPets = petRepository.getAllPets()
        val skillIdByName = petRepository.getAllSkills().associate { it.name to it.id }
        val local = petBuildRepository.getAll().associateBy { it.id }
        val remoteIds = cloud.map { it.petBuildUid }.toSet()
        val lastLocal = lastSyncLocalMs
        val algoVersion = prefs.getInt(KEY_MERGE_ALGO_VERSION, 0)
        // 合并规则升级 ⇒ 远端水位归零重放一次（让 game_base_conf_id 等新规则作用到既有配置）
        val lastRemote = if (algoVersion < MERGE_ALGO_VERSION) 0L else lastSyncRemoteMs
        var imported = 0
        var updatedLocal = 0
        var deletedLocal = 0
        var maxRemoteToken = lastRemote

        for (c in cloud) {
            val remoteToken = c.clientUpdatedAt ?: serverIsoToMs(c.updatedAt) ?: 0L
            if (remoteToken > maxRemoteToken) maxRemoteToken = remoteToken
            val localBuild = local[c.petBuildUid]
            if (localBuild == null) {
                val form = matchForm(c, allPets) ?: continue
                petBuildRepository.saveSynced(
                    c.toPetBuild(form, skillIdByName, (remoteToken / 1000).takeIf { it > 0 } ?: 0L),
                )
                imported++
                continue
            }
            val action = TeamMerge.decide(
                hasLocal = true,
                remoteToken = remoteToken,
                localUpdatedAtSec = localBuild.updatedAt,
                isDirty = localBuild.isDirty,
                lastSyncLocalMs = lastLocal,
                lastSyncRemoteMs = lastRemote,
            )
            if (action == TeamMerge.Action.NONE) continue
            if (action == TeamMerge.Action.KEEP_LOCAL) {
                Log.i(
                    "LoyShowdown",
                    "[PetBuildSyncRepository.syncNow] 冲突保留本地「${localBuild.petName}」" +
                        "（本地 ${localBuild.updatedAt * 1000} > 云端 $remoteToken）",
                )
                continue
            }
            val form = matchForm(c, allPets) ?: continue
            petBuildRepository.saveSynced(
                c.toPetBuild(form, skillIdByName, (remoteToken / 1000).takeIf { it > 0 } ?: 0L),
            )
            updatedLocal++
        }

        // 云端删除 → 本地跟随（仅「本地自上次同步后未动过」的配置）
        if (lastLocal > 0L) {
            for (l in local.values) {
                if (remoteIds.contains(l.id)) continue
                val action = TeamMerge.decideMissingRemote(
                    hasLocal = true,
                    localUpdatedAtSec = l.updatedAt,
                    isDirty = l.isDirty,
                    lastSyncLocalMs = lastLocal,
                )
                if (action == TeamMerge.Action.DELETE_LOCAL) {
                    petBuildRepository.deleteLocal(l.id)
                    deletedLocal++
                    Log.i("LoyShowdown", "[PetBuildSyncRepository.syncNow] 云端已删，本地跟随删除「${l.petName}」")
                }
            }
        }

        // 推送：脏配置 + 删除 UID
        val dirty = petBuildRepository.getDirtyBuilds()
        val deletes = petBuildRepository.listDeletedUids()
        var pushed = 0
        if (dirty.isNotEmpty() || deletes.isNotEmpty()) {
            val body = JSONObject()
                .put("upserts", JSONArray().apply { dirty.forEach { put(buildSpec(it)) } })
                .put("deletes", JSONArray().apply { deletes.forEach { put(it) } })
            authRepository.authedPost(ServerConfig.PET_BUILDS_INCREMENTAL, body.toString())
            petBuildRepository.clearAllDirty()
            petBuildRepository.clearDeletedUids()
            pushed = dirty.size
        }

        val syncedAt = nowIso()
        setLastSyncAt(syncedAt)
        lastSyncLocalMs = System.currentTimeMillis()
        lastSyncRemoteMs = maxRemoteToken
        prefs.edit().putInt(KEY_MERGE_ALGO_VERSION, MERGE_ALGO_VERSION).apply()
        Log.i(
            "LoyShowdown",
            "[PetBuildSyncRepository.syncNow] 完成: 导入=$imported 更新=$updatedLocal " +
                "上传=$pushed 远端删=${deletes.size} 跟随删=$deletedLocal",
        )
        SyncResult(
            imported = imported,
            updatedLocal = updatedLocal,
            pushed = pushed,
            deletedRemote = deletes.size,
            deletedLocal = deletedLocal,
            syncedAt = syncedAt,
        )
    }

    /** RFC3339 → epoch 毫秒（解析失败 null，不猜）。 */
    private fun serverIsoToMs(iso: String?): Long? {
        if (iso.isNullOrBlank()) return null
        return runCatching { OffsetDateTime.parse(iso).toInstant().toEpochMilli() }.getOrNull()
    }

    // ── SavedPetBuildSpec 构造 ──

    /**
     * 本地 PetBuild → SavedPetBuildSpec JSON。
     * 字段名与 Flutter SavedPetBuildSpec.toJson 逐一对齐（服务端按此结构解析）。
     */
    private fun buildSpec(build: PetBuild): JSONObject {
        Log.d("LoyShowdown", "[PetBuildSyncRepository.buildSpec] 构造 spec: id=${build.id}, petName=${build.petName}")
        val spec = JSONObject()
            .put("pet_build_uid", build.id)
            .put("form_id", build.petFormId)
            .put("skill_ids", JSONArray().apply {
                build.skillNames.forEach { put(it) }
            })
            .put("build_name", build.description)
            .put("nature_name", build.nature)
            .put("bloodline", if (build.bloodline.isNotEmpty()) build.bloodline else JSONObject.NULL)
            .put("ball_type", build.ballType?.ifBlank { null } ?: JSONObject.NULL)
            .put("iv_hp", build.ivHp)
            .put("iv_attack", build.ivAttack)
            .put("iv_magic_attack", build.ivMagicAttack)
            .put("iv_defense", build.ivDefense)
            .put("iv_magic_defense", build.ivMagicDefense)
            .put("iv_speed", build.ivSpeed)
            .put("game_base_conf_id", JSONObject.NULL)
            .put("game_skill_ids", JSONArray())
            .put("pack_family_id", ServerConfig.PACK_FAMILY_ID)
            .put("pack_version", ServerConfig.PACK_VERSION)
            // ADR-186 v1.1：版本令牌 + 元数据（旧 spec 无这些字段 ⇒ 跨端只能按名对位且分享状态丢失）
            .put("updated_at_ms", if (build.updatedAt > 0) build.updatedAt * 1000 else System.currentTimeMillis())
            .put("tags", JSONArray().apply {
                build.tags.forEach { put(it) }
            })
            .put("is_shared", build.isShared)
            .put("shared_build_id", build.sharedBuildId ?: JSONObject.NULL)
            .put("publish_title", build.publishTitle)
            .put("publish_description", build.publishDescription)
            .put("pet_name", build.petName)
            .put("form_name", build.formName)
        // ADR-186 v1.1：服务端 GET /pet-builds 只回显固定列（不带 updated_at_ms/标签/分享状态），
        // 但 `canonical_json` 列原样存取 ⇒ 把完整 spec 塞进 canonical_json 当**无损载体**
        // （零服务端改动）。拉取侧优先从 canonical_json 还原，老记录为空则回落固定列。
        spec.put("canonical_json", spec.toString())
        return spec
    }

    // ── 解析 ──

    /** GET /pet-builds 响应 → CloudPetBuild 列表（pet_build_uid 为空的脏数据跳过，对齐 Flutter）。 */
    private fun parseCloudBuilds(json: JsonObject): List<CloudPetBuild> {
        val buildsArr = json.getAsJsonArray("pet_builds") ?: return emptyList()
        val result = mutableListOf<CloudPetBuild>()
        for (el in buildsArr) {
            val obj = el.asJsonObject
            val canonical = obj.get("canonical_json")?.takeIf { !it.isJsonNull }?.asString
                ?.let { raw -> runCatching { com.google.gson.JsonParser.parseString(raw).asJsonObject }.getOrNull() }
            // 字段来源：canonical_json（完整 spec）优先，缺失回落固定列
            fun str(key: String): String? =
                canonical?.get(key)?.takeIf { !it.isJsonNull }?.asString
                    ?: obj.get(key)?.takeIf { !it.isJsonNull }?.asString
            fun int(key: String): Int =
                canonical?.get(key)?.takeIf { !it.isJsonNull }?.let { runCatching { it.asInt }.getOrNull() }
                    ?: obj.get(key)?.takeIf { !it.isJsonNull }?.let { runCatching { it.asInt }.getOrNull() }
                    ?: 0
            fun long(key: String): Long? =
                canonical?.get(key)?.takeIf { !it.isJsonNull }?.let { runCatching { it.asLong }.getOrNull() }
                    ?: obj.get(key)?.takeIf { !it.isJsonNull }?.let { runCatching { it.asLong }.getOrNull() }
            fun bool(key: String): Boolean =
                (canonical?.get(key)?.takeIf { !it.isJsonNull }?.let { runCatching { it.asBoolean }.getOrNull() }
                    ?: obj.get(key)?.takeIf { !it.isJsonNull }?.let { runCatching { it.asBoolean }.getOrNull() }) == true
            fun strList(key: String): List<String> {
                val arr = canonical?.getAsJsonArray(key) ?: obj.getAsJsonArray(key) ?: return emptyList()
                return arr.mapNotNull { el2 -> runCatching { el2.asString }.getOrNull()?.takeIf { it.isNotBlank() } }
            }
            val uid = str("pet_build_uid") ?: continue
            result.add(
                CloudPetBuild(
                    petBuildUid = uid,
                    formId = str("form_id") ?: "",
                    skillNames = strList("skill_ids"),
                    buildName = str("build_name"),
                    natureName = str("nature_name"),
                    bloodline = str("bloodline"),
                    ballType = str("ball_type"),
                    ivHp = int("iv_hp"),
                    ivAttack = int("iv_attack"),
                    ivMagicAttack = int("iv_magic_attack"),
                    ivDefense = int("iv_defense"),
                    ivMagicDefense = int("iv_magic_defense"),
                    ivSpeed = int("iv_speed"),
                    tags = strList("tags"),
                    petName = str("pet_name"),
                    formName = str("form_name"),
                    packFamilyId = str("pack_family_id"),
                    packVersion = str("pack_version"),
                    updatedAt = str("updated_at") ?: "",
                    clientUpdatedAt = long("updated_at_ms"),
                    gameBaseConfId = long("game_base_conf_id")?.toInt(),
                    isShared = bool("is_shared"),
                    sharedBuildId = str("shared_build_id"),
                    publishTitle = str("publish_title").orEmpty(),
                    publishDescription = str("publish_description").orEmpty(),
                )
            )
        }
        return result
    }

    // ── 宽松映射 ──

    /**
     * 宽松映射：云端配置 → 本地种子库形态。
     * 优先 form_id 精确匹配（云端存 formUid）；失败按 pet_name + form_name 名称兜底；
     * 再失败仅按 pet_name（对齐 TeamSyncRepository.matchForm 策略）。
     */
    private suspend fun matchForm(
        cloud: CloudPetBuild,
        allPets: List<PetForm>,
    ): PetForm? {
        // ① form_id 精确匹配（同端 round-trip 稳定；跨端 uid 算法不同则不中）
        if (cloud.formId.isNotBlank()) {
            allPets.firstOrNull { it.id == cloud.formId }?.let {
                Log.d("LoyShowdown", "[PetBuildSyncRepository.matchForm] 匹配方式: 精确匹配 form_id=${cloud.formId}")
                return it
            }
        }
        // ② 游戏原始 ID（跨端唯一、不可伪造；Web/Android 新版上传都带）
        cloud.gameBaseConfId?.takeIf { it > 0 }?.let { gid ->
            runCatching { petRepository.getPetByGameId(gid) }.getOrNull()?.let {
                Log.d("LoyShowdown", "[PetBuildSyncRepository.matchForm] 匹配方式: game_base_conf_id=$gid")
                return it
            }
        }
        // ② 名称 + 形态名兜底
        val name = cloud.petName ?: return null
        val byName = allPets.filter { it.petName == name }
        val formName = cloud.formName.orEmpty()
        if (formName.isNotBlank()) {
            byName.firstOrNull { it.formName == formName }?.let {
                Log.d("LoyShowdown", "[PetBuildSyncRepository.matchForm] 匹配方式: 名称兜底 petName=$name, formName=$formName")
                return it
            }
        }
        // ③ 仅名称（取第一条命中）
        byName.firstOrNull()?.let {
            Log.d("LoyShowdown", "[PetBuildSyncRepository.matchForm] 匹配方式: 仅名称兜底 petName=$name")
            return it
        }
        Log.d("LoyShowdown", "[PetBuildSyncRepository.matchForm] 匹配失败")
        return null
    }

    /** 云端配置 → 本地 PetBuild（技能名反查 id，取前 4 个）。 */
    private fun CloudPetBuild.toPetBuild(
        form: PetForm,
        skillIdByName: Map<String, Int>,
        updatedAtSec: Long = 0L,
    ): PetBuild = PetBuild(
        id = petBuildUid,
        petFormId = form.id,
        petName = form.petName,
        formName = form.formName,
        familyId = form.familyId,
        primaryType = form.primaryType,
        secondaryType = form.secondaryType,
        nature = natureName ?: "无修正",
        bloodline = bloodline ?: "",
        ballType = ballType?.ifBlank { null },
        skillIds = skillNames.mapNotNull { skillIdByName[it] }.distinct().take(4),
        skillNames = skillNames.take(4),
        ivHp = ivHp,
        ivAttack = ivAttack,
        ivMagicAttack = ivMagicAttack,
        ivDefense = ivDefense,
        ivMagicDefense = ivMagicDefense,
        ivSpeed = ivSpeed,
        tags = tags,
        description = buildName ?: "",
        createdAt = System.currentTimeMillis(),
        updatedAt = updatedAtSec,
        isShared = isShared,
        sharedBuildId = sharedBuildId,
        publishTitle = publishTitle,
        publishDescription = publishDescription,
    )

    // ── 辅助 ──

    /** 当前时间 ISO 字符串（服务端未返回 synced_at 时兜底）。 */
    private fun nowIso(): String =
        OffsetDateTime.now().format(DateTimeFormatter.ISO_OFFSET_DATE_TIME)

    companion object {
        private const val PREFS_NAME = "pet_build_sync"
        /** 上次同步时间 key（任务约定：SharedPreferences key "pet_build_last_sync_at"）。 */
        private const val KEY_LAST_SYNC_AT = "pet_build_last_sync_at"
        private const val KEY_LAST_SYNC_LOCAL_MS = "pet_build_sync_local_ms"
        private const val KEY_LAST_SYNC_REMOTE_MS = "pet_build_sync_remote_ms"
        private const val KEY_MERGE_ALGO_VERSION = "pet_build_merge_algo"
        /**
         * 合并算法版本：
         * - 1 = 初版（form_id/名称兜底，无版本令牌）；
         * - 2 = `game_base_conf_id` 优先 + `updated_at_ms` 令牌 + 删除墓碑（ADR-186 v1.1）。
         */
        private const val MERGE_ALGO_VERSION = 2
    }
}
