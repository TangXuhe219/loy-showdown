package com.loyshowdown.core.data.repository

import com.google.gson.JsonArray
import com.google.gson.JsonObject
import com.loyshowdown.core.data.constants.ServerConfig
import com.loyshowdown.core.data.model.Team
import com.loyshowdown.core.data.model.TeamMerge
import com.loyshowdown.core.data.model.TeamSlot
import com.loyshowdown.core.data.team.CloudSlotPlacement
import javax.inject.Inject
import javax.inject.Singleton
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext
import org.json.JSONArray
import org.json.JSONObject
import android.app.Application
import android.content.Context
import android.util.Log

/**
 * 队伍云同步仓库 —— 拉取恢复 + 增量/全量上传（对齐 Flutter team_sync_provider）。
 *
 * 实际实现效果（2026-08-14）：
 * 1. [fetchCloudTeams]：鉴权 GET /teams，解析 SavedTeamSpec（team_build_spec 为 null
 *    的脏数据跳过，与 Flutter team_sync_api_client 一致）。
 * 2. [restoreToLocal]：云端队伍宽松映射回本地种子库后**覆盖式**写入 teams.db
 *    （经 saveTeamSynced 不标脏，避免刚恢复即被再次上传）：
 *    - form_id 映射：先按 form_uid 精确匹配 → 失败按 pet_name(+form_name) 名称兜底
 *      → 仍失败的槽位置空不阻断（宽松恢复）
 *    - skill_ids 为技能名字符串 → 种子库技能名→id 映射，未命中的技能丢弃
 *    - nature_name/bloodline 直接对应
 * 3. [uploadIncremental]：脏队伍（is_dirty=1）→ upserts + deleted_team_uids → deletes，
 *    POST /teams/incremental；成功后清脏标记 + 清删除记录。
 * 4. [uploadFull]：全部本地队伍 → POST /teams/sync（服务端 DELETE 全部 + INSERT），
 *    成功后同样清脏/清删除记录（用于首次同步或对账）。
 *
 * SavedTeamSpec 构造约定（服务端零校验、纯存储镜像）：
 * - form_id 用种子库 form_uid（Android 无 packetFormId 概念）
 * - skill_ids 用技能名（与 Flutter 一致，技能名全局唯一）
 * - IV 六项传 0（本地 Team 模型暂未含 IV）、game 字段省略
 *
 * ✅ 符合 L1-013（网络/DB 均收敛在 Repository，写入经 TeamRepository → Rust Core）
 */
@Singleton
class TeamSyncRepository @Inject constructor(
    private val application: Application,
    private val authRepository: AuthRepository,
    private val petRepository: PetRepository,
    private val teamRepository: TeamRepository,
) {

    // ── 上次同步时间持久化（2026-09-16 对齐 Flutter lastTeamSyncAtProvider +
    // PetBuildSyncRepository 既有模式；云同步状态栏展示用）──

    private val prefs = application.getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE)

    /** 读取上次同步时间（ISO 字符串；null = 从未同步）。 */
    fun getLastSyncAt(): String? = prefs.getString(KEY_LAST_SYNC_AT, null)

    private fun setLastSyncAt(iso: String) {
        prefs.edit().putString(KEY_LAST_SYNC_AT, iso).apply()
        Log.i("LoyShowdown", "[TeamSyncRepository.setLastSyncAt] 记录同步时间: $iso")
    }

    // ── ADR-464 S2：剧本 side-store（SharedPreferences JSON map；键语义见 KEY_GAMESCRIPTS 注记） ──

    private fun loadGamescriptStore(): JSONObject = runCatching {
        JSONObject(prefs.getString(KEY_GAMESCRIPTS, "{}") ?: "{}")
    }.getOrDefault(JSONObject())

    private fun saveGamescriptStore(store: JSONObject) {
        prefs.edit().putString(KEY_GAMESCRIPTS, store.toString()).apply()
    }

    /** 云端剧本落 side-store（有键才动：对象=存原文、显式 null=删除；无键=旧客户端不动）。 */
    private fun recordGamescript(cloud: CloudTeam) {
        if (!cloud.gameScriptPresent) return
        val store = loadGamescriptStore()
        if (cloud.gameScriptJson != null) store.put(cloud.teamUid, cloud.gameScriptJson)
        else store.remove(cloud.teamUid)
        saveGamescriptStore(store)
    }

    private companion object {
        const val PREFS_NAME = "team_sync_prefs"
        const val KEY_LAST_SYNC_AT = "last_team_sync_at"
        /** 上次同步的本机时钟（毫秒）——判本地是否改过（本机时钟自洽，不与服务端混比）。 */
        const val KEY_LAST_SYNC_LOCAL_MS = "last_team_sync_local_ms"
        /** 上次同步见过的最大远端版本令牌（毫秒）——判云端是否变过。 */
        const val KEY_LAST_SYNC_REMOTE_MS = "last_team_sync_remote_ms"
        /** 合并算法版本（升级后强制重放一次云端，让改进的解析规则作用到已导入队伍）。 */
        const val KEY_MERGE_ALGO_VERSION = "merge_algo_version"
        /**
         * 当前合并算法版本：
         * - 1 = 初版（只能 form_uid/名称兜底；跨端 form_uid 不同 ⇒ 同名多形态可能取错）；
         * - 2 = **game_base_conf_id 优先**（跨端唯一锚，ADR-186 D6）。
         * 升级时把 `lastRemote` 视作 0 重放一次：不脏的本地队伍会按新规则重新导入，
         * 用户新改过的（脏）仍按「最新修改胜」保留。
         */
        const val MERGE_ALGO_VERSION = 2
        /**
         * ADR-464 S2：队伍剧本（`team_gamescript/v1`）side-store 键。
         *
         * 为什么不进本地 [com.loyshowdown.core.data.model.Team] / FfiTeam：本地 Team 经
         * Rust Core（FfiTeam）持久化，加字段 = UniFFI record 变更 ⇒ 校验和变化，绑定与 .so
         * 必须同批重生成（UniFFI 校验和事故型，CORR-RELEASE-019）——Android UI 归 ADR-385 P1 阵容批
         * （D11 已拍板），迁移前不值得为「透传」动 FFI。故剧本原文以 SharedPreferences
         * JSON map（teamUid → 原样 JSON 字符串）side-store：
         * - 上传方向：`buildSavedTeamSpec` 从这里注入 `game_script`（**不带 = 一次同步冲掉
         *   Web 写入的剧本**，CORR-LINEUP-020 同型事故）；
         * - 下载方向：云端带键即跟随（对象=存原文、显式 null=删除），**无键（旧客户端）不动**；
         * - Android 无 UI：永不解释/改写内容，纯字节保真。
         */
        const val KEY_GAMESCRIPTS = "team_gamescripts"
    }

    /** 当前时刻 ISO 时间戳（同步成功后落 prefs）。 */
    private fun nowIso(): String = java.time.OffsetDateTime.now().toString()

    /** 恢复结果统计。 */
    data class RestoreResult(
        val restoredTeams: Int,
        val skippedTeams: Int,
        val unmatchedSlots: Int,
    )

    /** 上传结果统计。 */
    data class UploadResult(
        val upserted: Int,
        val deleted: Int,
    )

    /** 待同步概览（UI 展示用）。 */
    data class PendingSync(
        val dirtyTeams: Int,
        val deletedTeams: Int,
    ) {
        val isEmpty: Boolean get() = dirtyTeams == 0 && deletedTeams == 0
    }

    /** 云端队伍（解析后的中间模型）。 */
    data class CloudTeam(
        val teamUid: String,
        val teamName: String,
        val pets: List<CloudPet>,
        /** 2026-10-27：随机槽（slot_index + random_type）；旧客户端缺省空。 */
        val randomSlots: List<CloudRandomSlot> = emptyList(),
        /** 服务端记录的最后写入时间（RFC3339；合并的版本令牌，ADR-186）。 */
        val updatedAt: String? = null,
        /**
         * 上传端写入的**客户端修改时间**（epoch 毫秒；spec 内 `updated_at_ms`）。
         *
         * 为什么还要这个：服务端 `updated_at` 是「服务器收到的时刻」，不是「用户改动的时刻」。
         * 离线设备晚推送会把旧配置盖上新服务器时间；用客户端时间比较才能收敛到「最新修改」。
         * 缺失（旧客户端上传）⇒ 回落服务端时间。
         */
        val clientUpdatedAt: Long? = null,
        /** 云端共鸣魔法名称（服务端 SavedTeamSpec.resonanceMagic 存名称字符串，对齐 Flutter v55）。 */
        val resonanceMagic: String? = null,
        /** 云端队伍用途（`selfUse` / `sharing`；缺省按自用，对齐 Flutter TeamPurpose 恢复语义，ADR-028 第二部分）。 */
        val purpose: String = ServerConfig.TEAM_PURPOSE_SELF_USE,
        // ── ADR-186：跨端元数据保真（旧客户端缺省 = 空） ──
        val tags: List<String> = emptyList(),
        // ── ADR-464 S2：队伍剧本透传（side-store；Android 无 UI，纯字节保真） ──
        /** 云端 spec 是否带 `game_script` 键：false = 旧客户端（缺字段，本地副本不动）。 */
        val gameScriptPresent: Boolean = false,
        /** 剧本原文（对象 → JSON 字符串）；null = 云端显式 null（Web 端已删剧本，本地跟随删除）。 */
        val gameScriptJson: String? = null,
        val description: String = "",
        val isShared: Boolean = false,
        val sharedLineupId: String? = null,
    )

    /** 云端随机槽（SavedTeamSpec.random_slots；无具体精灵，仅槽位+属性）。 */
    data class CloudRandomSlot(
        val slotIndex: Int,
        val randomType: String?,
    )

    /** 云端精灵构建条目（SavedPetBuildEntry 的恢复相关字段）。 */
    data class CloudPet(
        /** 原槽位下标（0..5）；旧 spec 缺省 null → 按 pets 顺序落位。 */
        val slotIndex: Int? = null,
        val formId: String?,
        val petName: String?,
        val formName: String?,
        val skillNames: List<String>,
        val natureName: String?,
        val bloodline: String?,
        /** 六维个体值（内部值 0~60；ADR-186 之前恢复丢弃个体值 ⇒ 跨端同步后配装退化）。 */
        val ivs: List<Int> = List(6) { 0 },
        /** 捕捉球类型（表单字段，canonical 不含；spec 有则带上）。 */
        val ballType: String? = null,
        /**
         * 原游戏精灵 ID（`game_base_conf_id`；跨端唯一、不可伪造的形态锚）。
         *
         * 为什么必须有：`form_id` 是各端自己算的 uid（Web 哈希 / Android 种子库 uid），
         * **跨端不一致** ⇒ 旧实现只能靠名称兜底（同名多形态会取错形态，实机日志
         * 「仅名称兜底 petName=…」即此）。game id 是游戏原始值，反查才准确。
         */
        val gameBaseConfId: Int? = null,
    )

    /** 待同步统计：脏队伍数 + 待上报删除数。 */
    suspend fun pendingSync(): PendingSync = withContext(Dispatchers.IO) {
        teamRepository.initialize()
        val allTeams = teamRepository.loadAllTeams()
        val dirtyCount = allTeams.count { it.isDirty }
        val deletedCount = uniffi.loy_showdown_ffi.listDeletedUids().size
        Log.d("LoyShowdown", "[TeamSyncRepository.pendingSync] 脏队伍数: count=$dirtyCount")
        Log.d("LoyShowdown", "[TeamSyncRepository.pendingSync] 待删除数: count=$deletedCount")
        PendingSync(
            dirtyTeams = dirtyCount,
            deletedTeams = deletedCount,
        )
    }

    /** 拉取云端队伍列表（仅解析，不写库）。未登录或网络失败抛异常。 */
    suspend fun fetchCloudTeams(): List<CloudTeam> = withContext(Dispatchers.IO) {
        Log.i("LoyShowdown", "[TeamSyncRepository.fetchCloudTeams] 开始拉取云端队伍")
        val json = try {
            authRepository.authedGet(ServerConfig.TEAMS_GET)
        } catch (e: Exception) {
            Log.e("LoyShowdown", "[TeamSyncRepository.fetchCloudTeams] 拉取异常: $e")
            throw e
        }
        val teams = parseCloudTeams(json)
        Log.d("LoyShowdown", "[TeamSyncRepository.fetchCloudTeams] 返回数量: count=${teams.size}")
        teams
    }

    /**
     * 恢复云端队伍到本地：覆盖式写入（清空本地 → 宽松映射 → 逐队 synced 保存）。
     * 返回恢复统计；映射失败的槽位置空，不阻断整体恢复。
     */
    suspend fun restoreToLocal(): RestoreResult = withContext(Dispatchers.IO) {
        Log.i("LoyShowdown", "[TeamSyncRepository.restoreToLocal] 开始恢复云端队伍到本地")
        val cloudTeams = try {
            fetchCloudTeams()
        } catch (e: Exception) {
            Log.e("LoyShowdown", "[TeamSyncRepository.restoreToLocal] 拉取云端队伍异常: $e")
            throw e
        }
        Log.d("LoyShowdown", "[TeamSyncRepository.restoreToLocal] 云端队伍数: count=${cloudTeams.size}")

        // 种子库查询表（form_uid → PetForm、petName 兜底、技能名 → id）
        val allPets = petRepository.getAllPets()
        val skillIdByName = petRepository.getAllSkills()
            .associate { it.name to it.id }

        // 覆盖式：清空本地现有队伍（等价 Flutter 删本地 + 插云端）
        teamRepository.loadAllTeams().forEach { teamRepository.deleteTeam(it.id) }
        // 覆盖恢复后，此前的删除上报记录已无意义（本地即云端镜像），清空
        uniffi.loy_showdown_ffi.clearDeletedUids()

        var restored = 0
        var skipped = 0
        var unmatched = 0

        for (cloud in cloudTeams) {
            // ADR-278 D1：落位规则收敛到 CloudSlotPlacement（与自动合并 cloudToLocalTeam 同一实现）。
            // 旧实现两处各写一版，cloudToLocalTeam 漏 random_slots ⇒ 随机槽被同步冲成空槽。
            val placement = CloudSlotPlacement.place(
                pets = cloud.pets.map { pet ->
                    val form = matchForm(pet, allPets)
                    CloudSlotPlacement.PetEntry(
                        slotIndex = pet.slotIndex,
                        slot = form?.let {
                            TeamSlot(
                                petFormId = it.id,
                                skills = pet.skillNames
                                    .mapNotNull { name -> skillIdByName[name] }
                                    .distinct()
                                    .take(4),
                                nature = pet.natureName,
                                bloodline = pet.bloodline,
                            )
                        },
                    )
                },
                randoms = cloud.randomSlots.map {
                    CloudSlotPlacement.RandomEntry(it.slotIndex, it.randomType)
                },
            )
            unmatched += placement.unresolvedPets
            // 全空（无精灵且无随机槽）才跳过；只有随机槽的队伍合法（ADR-278 D2）
            if (!placement.hasContent) {
                skipped++
                continue
            }
            val fullSlots = placement.slots
            // ADR-028 闭环：云端共鸣魔法名称 → itemId（名称匹配失败 = 未携带，对齐 Flutter v55 恢复语义）
            val resonanceMagicItemId = cloud.resonanceMagic?.let { name ->
                petRepository.resonanceMagics().firstOrNull { it.name == name }?.itemId
            }
            teamRepository.saveTeamSynced(
                Team(
                    id = cloud.teamUid,
                    name = cloud.teamName.ifBlank { "云端队伍" },
                    slots = fullSlots,
                    resonanceMagicItemId = resonanceMagicItemId,
                    // 用途恢复（2026-08-25 · ADR-028 第二部分）：云端 purpose → 本地 Team.purpose；
                    // 账号归属由 TeamRepository.saveTeamSynced 统一写当前账号（未登录 null）。
                    purpose = cloud.purpose,
                )
            )
            // ADR-464 S2：剧本 side-store 跟随云端（覆盖式恢复 = 本地即云端镜像，含删除跟随）
            recordGamescript(cloud)
            restored++
        }

        Log.i("LoyShowdown", "[TeamSyncRepository.restoreToLocal] 恢复结果: 成功=$restored, 跳过=$skipped, 未匹配=$unmatched")
        setLastSyncAt(nowIso())
        RestoreResult(
            restoredTeams = restored,
            skippedTeams = skipped,
            unmatchedSlots = unmatched,
        )
    }

    /**
     * 增量上传：脏队伍 upserts + 删除 UID deletes → POST /teams/incremental。
     * 成功后清除本地脏标记与删除记录。无待同步内容时直接返回 (0, 0)。
     * 前置：petRepository 已 initialize（技能名反查依赖种子库缓存）。
     */
    suspend fun uploadIncremental(): UploadResult = withContext(Dispatchers.IO) {
        teamRepository.initialize()
        Log.i("LoyShowdown", "[TeamSyncRepository.uploadIncremental] 开始增量上传")

        val dirtyTeams = teamRepository.loadAllTeams().filter { it.isDirty }
        val deletedUids = uniffi.loy_showdown_ffi.listDeletedUids()
        Log.d("LoyShowdown", "[TeamSyncRepository.uploadIncremental] 脏队伍数: count=${dirtyTeams.size}")
        Log.d("LoyShowdown", "[TeamSyncRepository.uploadIncremental] 待删除数: count=${deletedUids.size}")
        if (dirtyTeams.isEmpty() && deletedUids.isEmpty()) {
            return@withContext UploadResult(0, 0)
        }

        val body = JSONObject()
            .put("upserts", JSONArray().apply {
                dirtyTeams.forEach { put(buildSavedTeamSpec(it, resonanceMagicIdToName())) }
            })
            .put("deletes", JSONArray().apply {
                deletedUids.forEach { put(it) }
            })

        try {
            authRepository.authedPost(ServerConfig.TEAMS_INCREMENTAL, body.toString())
        } catch (e: Exception) {
            Log.e("LoyShowdown", "[TeamSyncRepository.uploadIncremental] 上传异常: $e")
            throw e
        }

        // 成功后清本地追踪状态
        uniffi.loy_showdown_ffi.clearAllDirty()
        uniffi.loy_showdown_ffi.clearDeletedUids()
        // ADR-464 S2：已删队伍的剧本 side-store 条目跟随清理（防悬挂条目随新 uid 复用复活）
        if (deletedUids.isNotEmpty()) {
            val store = loadGamescriptStore()
            var removed = 0
            deletedUids.forEach { uid -> if (store.has(uid)) { store.remove(uid); removed++ } }
            if (removed > 0) saveGamescriptStore(store)
        }
        setLastSyncAt(nowIso())

        Log.i("LoyShowdown", "[TeamSyncRepository.uploadIncremental] 上传结果: upserted=${dirtyTeams.size}, deleted=${deletedUids.size}")
        UploadResult(upserted = dirtyTeams.size, deleted = deletedUids.size)
    }

    /**
     * 全量上传：本地全部队伍 → POST /teams/sync（服务端覆盖式替换）。
     * 用于首次同步或对账；成功后同样清脏/清删除记录。
     * 前置：petRepository 已 initialize。
     */
    suspend fun uploadFull(): UploadResult = withContext(Dispatchers.IO) {
        teamRepository.initialize()
        Log.i("LoyShowdown", "[TeamSyncRepository.uploadFull] 开始全量上传")

        val teams = teamRepository.loadAllTeams()
        Log.d("LoyShowdown", "[TeamSyncRepository.uploadFull] 队伍数: count=${teams.size}")
        val magicIdToName = resonanceMagicIdToName()
        val body = JSONObject()
            .put("teams", JSONArray().apply {
                teams.forEach { put(buildSavedTeamSpec(it, magicIdToName)) }
            })

        try {
            authRepository.authedPost(ServerConfig.TEAMS_SYNC, body.toString())
        } catch (e: Exception) {
            Log.e("LoyShowdown", "[TeamSyncRepository.uploadFull] 上传异常: $e")
            throw e
        }

        uniffi.loy_showdown_ffi.clearAllDirty()
        uniffi.loy_showdown_ffi.clearDeletedUids()
        setLastSyncAt(nowIso())

        Log.i("LoyShowdown", "[TeamSyncRepository.uploadFull] 上传结果: upserted=${teams.size}")
        UploadResult(upserted = teams.size, deleted = 0)
    }

    // ── 自动同步（ADR-186）：拉取 → 合并 → 上传 ─────────────────────────────

    /** 一次自动同步的结果（诊断/UI 摘要；0 = 无变化）。 */
    data class SyncResult(
        val imported: Int,
        val updatedLocal: Int,
        val pushed: Int,
        val deletedRemote: Int,
        val deletedLocal: Int,
        val syncedAt: String,
    ) {
        val hasChanges: Boolean
            get() = imported + updatedLocal + pushed + deletedRemote + deletedLocal > 0
    }

    /** 上次成功同步时的本机时钟（毫秒；判「本地自上次同步后是否改过」）。 */
    private var lastSyncLocalMs: Long
        get() = prefs.getLong(KEY_LAST_SYNC_LOCAL_MS, 0L)
        set(value) = prefs.edit().putLong(KEY_LAST_SYNC_LOCAL_MS, value).apply()

    /** 上次成功同步时见过的最大远端版本令牌（毫秒；判「云端自上次同步后是否变过」）。 */
    private var lastSyncRemoteMs: Long
        get() = prefs.getLong(KEY_LAST_SYNC_REMOTE_MS, 0L)
        set(value) = prefs.edit().putLong(KEY_LAST_SYNC_REMOTE_MS, value).apply()

    /**
     * **自动同步入口**（各端同语义，ADR-186）：拉云端 → 按「最新修改胜」合并 → 推本地脏记录。
     *
     * 规则（团队级 last-write-wins，版本令牌 = 客户端修改时间 `updated_at_ms`，缺失回落服务端时间）：
     * 1. 云端有、本地无 ⇒ 导入（保留云端时间，不标脏）；
     * 2. 双方都有且**云端自上次同步后变过** ⇒
     *    - 本地也改过且本地更新 ⇒ 保留本地（随后上传，`is_dirty` 已在保存时置位）；
     *    - 否则 ⇒ 云端覆盖本地（`saveTeamSynced`，保留云端时间）；
     * 3. 云端无、本地有 ⇒
     *    - 本地自上次同步后未改过且不脏 ⇒ **云端已删除** ⇒ 本地跟随删除（不记删除上报）；
     *    - 否则 ⇒ 本地新增/离线修改 ⇒ 随后上传；
     * 4. 推送：脏记录 + 删除 UID（`uploadIncremental`）；
     * 5. 成功才更新「最近同步」时间（失败保留脏标，下一次自然重试）。
     *
     * 为什么必须先拉后推：只推不拉会把别端的修改当成本地旧值再推回去（LWW 永远收敛不了）；
     * 旧实现（只推 + 手动「从云端恢复」全量覆盖）二选一，都会丢数据。
     */
    suspend fun syncNow(): SyncResult = withContext(Dispatchers.IO) {
        teamRepository.initialize()
        // 合并要把云端技能名反查成本地 id（依赖种子库缓存）；未初始化会整链失败。
        petRepository.initialize()
        if (!authRepository.isLoggedIn()) {
            Log.i("LoyShowdown", "[TeamSyncRepository.syncNow] 未登录，跳过")
            return@withContext SyncResult(0, 0, 0, 0, 0, getLastSyncAt().orEmpty())
        }
        Log.i("LoyShowdown", "[TeamSyncRepository.syncNow] 开始自动同步")
        val cloud = fetchCloudTeams()
        val allPets = petRepository.getAllPets()
        val skillIdByName = petRepository.getAllSkills().associate { it.name to it.id }
        val magicByName = petRepository.resonanceMagics().associateBy { it.name }
        val local = teamRepository.loadAllTeams().associateBy { it.id }
        val remoteIds = cloud.map { it.teamUid }.toSet()
        val lastLocal = lastSyncLocalMs
        val algoVersion = prefs.getInt(KEY_MERGE_ALGO_VERSION, 0)
        // 合并规则升级 ⇒ 把远端水位视为 0 重放一次（见 MERGE_ALGO_VERSION 注释）。
        val lastRemote = if (algoVersion < MERGE_ALGO_VERSION) 0L else lastSyncRemoteMs
        var imported = 0
        var updatedLocal = 0
        var deletedLocal = 0
        var maxRemoteToken = lastRemote

        for (c in cloud) {
            val remoteToken = c.clientUpdatedAt ?: serverIsoToMs(c.updatedAt) ?: 0L
            if (remoteToken > maxRemoteToken) maxRemoteToken = remoteToken
            val localTeam = local[c.teamUid]
            if (localTeam == null) {
                val team = cloudToLocalTeam(c, allPets, skillIdByName, magicByName) ?: continue
                teamRepository.saveTeamSynced(
                    team.copy(updatedAt = (remoteToken / 1000).takeIf { it > 0 } ?: 0L),
                )
                // ADR-464 S2：新导入队伍的剧本 side-store 跟随云端
                recordGamescript(c)
                imported++
                continue
            }
            // 决策 = 纯函数（`TeamMerge`，单测锁定；三端同规则）
            val action = TeamMerge.decide(
                hasLocal = true,
                remoteToken = remoteToken,
                localUpdatedAtSec = localTeam.updatedAt,
                isDirty = localTeam.isDirty,
                lastSyncLocalMs = lastLocal,
                lastSyncRemoteMs = lastRemote,
            )
            if (action == TeamMerge.Action.NONE) continue
            if (action == TeamMerge.Action.KEEP_LOCAL) {
                Log.i(
                    "LoyShowdown",
                    "[TeamSyncRepository.syncNow] 冲突保留本地「${localTeam.name}」" +
                        "（本地 ${localTeam.updatedAt * 1000} > 云端 $remoteToken）",
                )
                continue
            }
            val team = cloudToLocalTeam(c, allPets, skillIdByName, magicByName) ?: continue
            teamRepository.saveTeamSynced(
                team.copy(id = localTeam.id, updatedAt = (remoteToken / 1000).takeIf { it > 0 } ?: 0L),
            )
            // ADR-464 S2：take-remote 覆盖本地 = 云端剧本为准，side-store 跟随（含显式 null 删除）
            recordGamescript(c)
            updatedLocal++
        }

        // 云端删除 → 本地跟随（仅「本地自上次同步后未动过」的队；用户新改过的保留待上传）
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
                    uniffi.loy_showdown_ffi.deleteTeamLocal(l.id)
                    deletedLocal++
                    Log.i("LoyShowdown", "[TeamSyncRepository.syncNow] 云端已删，本地跟随删除「${l.name}」")
                }
            }
        }

        val pushed = uploadIncremental()
        val syncedAt = nowIso()
        // 无上传时 uploadIncremental 直接返回，不会写同步时间——这里统一落账（成功才算）。
        setLastSyncAt(syncedAt)
        lastSyncLocalMs = System.currentTimeMillis()
        lastSyncRemoteMs = maxRemoteToken
        prefs.edit().putInt(KEY_MERGE_ALGO_VERSION, MERGE_ALGO_VERSION).apply()
        Log.i(
            "LoyShowdown",
            "[TeamSyncRepository.syncNow] 完成: 导入=$imported 更新=$updatedLocal " +
                "上传=${pushed.upserted} 远端删=${pushed.deleted} 跟随删=$deletedLocal",
        )
        SyncResult(
            imported = imported,
            updatedLocal = updatedLocal,
            pushed = pushed.upserted,
            deletedRemote = pushed.deleted,
            deletedLocal = deletedLocal,
            syncedAt = syncedAt,
        )
    }

    /** RFC3339 → epoch 毫秒（解析失败 null，不猜）。 */
    private fun serverIsoToMs(iso: String?): Long? {
        if (iso.isNullOrBlank()) return null
        return runCatching { java.time.OffsetDateTime.parse(iso).toInstant().toEpochMilli() }.getOrNull()
    }

    /**
     * 云端行 → 本地 Team（宽松映射：form_uid 精确 > 名称；无精灵且无随机槽返回 null）。
     *
     * ADR-278 D1：与 [restoreToLocal] 共用 [CloudSlotPlacement]——此前本方法按 `cloud.pets`
     * 列表下标落位、完全忽略 `cloud.randomSlots`，导致每次进队伍页自动同步都把随机槽
     * 冲成空槽、且中间空槽后的精灵整体前移。
     */
    private suspend fun cloudToLocalTeam(
        cloud: CloudTeam,
        allPets: List<com.loyshowdown.core.data.model.PetForm>,
        skillIdByName: Map<String, Int>,
        magicByName: Map<String, com.loyshowdown.core.data.model.ResonanceMagic>,
    ): Team? {
        val placement = CloudSlotPlacement.place(
            pets = cloud.pets.map { pet ->
                CloudSlotPlacement.PetEntry(
                    slotIndex = pet.slotIndex,
                    slot = matchForm(pet, allPets)?.let { form ->
                        TeamSlot(
                            petFormId = form.id,
                            // 技能按名反查（跨端契约用名字）；未命中的技能丢弃（不猜）
                            skills = pet.skillNames.mapNotNull { skillIdByName[it] }.distinct().take(4),
                            nature = pet.natureName,
                            bloodline = pet.bloodline,
                            ivHp = pet.ivs.getOrElse(0) { 0 },
                            ivAttack = pet.ivs.getOrElse(1) { 0 },
                            ivMagicAttack = pet.ivs.getOrElse(2) { 0 },
                            ivDefense = pet.ivs.getOrElse(3) { 0 },
                            ivMagicDefense = pet.ivs.getOrElse(4) { 0 },
                            ivSpeed = pet.ivs.getOrElse(5) { 0 },
                            ballType = pet.ballType,
                        )
                    },
                )
            },
            randoms = cloud.randomSlots.map {
                CloudSlotPlacement.RandomEntry(it.slotIndex, it.randomType)
            },
        )
        if (!placement.hasContent) return null
        return Team(
            id = cloud.teamUid,
            name = cloud.teamName.ifBlank { "云端队伍" },
            slots = placement.slots,
            resonanceMagicItemId = cloud.resonanceMagic?.let { magicByName[it]?.itemId },
            purpose = cloud.purpose,
            // ADR-186：标签/描述/分享关联跨端保真（旧实现整包丢弃）
            tags = cloud.tags,
            description = cloud.description,
            isShared = cloud.isShared || cloud.purpose == ServerConfig.TEAM_PURPOSE_SHARING,
            sharedLineupId = cloud.sharedLineupId,
        )
    }

    // ── SavedTeamSpec 构造 ──

    /** 共鸣魔法 itemId → 名称映射（服务端契约存名称字符串，对齐 Flutter v55；FFI 失败回落常量）。 */
    private suspend fun resonanceMagicIdToName(): Map<Int, String> =
        petRepository.resonanceMagics().associate { it.itemId to it.name }

    /**
     * 本地 Team → SavedTeamSpec JSON。
     *
     * 优先使用 slot 的 canonicalJson（TeamCanonical 格式），
     * 没有则从旧字段组装（兼容过渡期）。
     */
    private suspend fun buildSavedTeamSpec(team: Team, resonanceMagicIdToName: Map<Int, String>): JSONObject {
        Log.d("LoyShowdown", "[TeamSyncRepository.buildSavedTeamSpec] 队伍名: ${team.name}, 槽位数: count=${team.slots.size}")
        val skillNameById = petRepository.getAllSkills().associate { it.id to it.name }
        val pets = JSONArray()
        val identityNames = mutableListOf<String>()

        val randomSlots = JSONArray()
        for ((slotIndex, slot) in team.slots.withIndex()) {
            // 2026-10-27：随机槽随 spec 上云（此前只传具体精灵 → 跨端同步后随机槽变空槽）。
            if (slot.slotType == "random") {
                randomSlots.put(
                    JSONObject()
                        .put("slot_index", slotIndex)
                        .put("random_type", slot.randomType ?: JSONObject.NULL),
                )
                continue
            }
            // 优先使用 canonicalJson
            if (slot.canonicalJson != null) {
                Log.d("LoyShowdown", "[TeamSyncRepository.buildSavedTeamSpec] 使用 canonicalJson")
                val canonical = JSONObject(slot.canonicalJson)
                canonical.put("slot_index", slotIndex)
                pets.put(canonical)
                identityNames.add(canonical.optString("pet_name", ""))
                continue
            }
            // 回退：从旧字段组装（个体值/咕噜球取槽位实际值：Rust FfiTeamSlot 无独立字段，
            // 已由 TeamRepository 经 canonicalJson 通道解析回 TeamSlot.iv* / ballType）
            val uid = slot.petFormId ?: continue
            val form = petRepository.getPetById(uid) ?: continue
            identityNames.add(form.petName)
            pets.put(
                JSONObject()
                    .put("slot_index", slotIndex)
                    .put("form_id", uid)
                    .put("pet_name", form.petName)
                    .put("form_name", form.formName)
                    .put("skill_ids", JSONArray().apply {
                        slot.skills.mapNotNull { skillNameById[it] }.forEach { put(it) }
                    })
                    .put("nature_name", slot.nature ?: JSONObject.NULL)
                    .put("bloodline", slot.bloodline ?: JSONObject.NULL)
                    // ADR-186：游戏原始 ID 随 spec 上云（跨端形态锚；缺省 null 不猜）
                    .put("game_base_conf_id", slot.gameBaseConfId?.toLong() ?: JSONObject.NULL)
                    .put("iv_hp", slot.ivHp)
                    .put("iv_attack", slot.ivAttack)
                    .put("iv_magic_attack", slot.ivMagicAttack)
                    .put("iv_defense", slot.ivDefense)
                    .put("iv_magic_defense", slot.ivMagicDefense)
                    .put("iv_speed", slot.ivSpeed)
                    .put("ball_type", slot.ballType ?: JSONObject.NULL)
            )
        }

        val identity = identityNames.joinToString("|")
        // ADR-028 闭环：共鸣魔法 itemId → 名称上传（服务端存名称字符串；null = 未携带）。
        // 对齐 Flutter v55 上传契约，恢复侧按名称反查 itemId（见 restoreToLocal）。
        val resonanceMagicName = team.resonanceMagicItemId?.let { resonanceMagicIdToName[it] }
        // 用途上传（2026-08-25 · ADR-028 第二部分）：真实 purpose 而非恒 selfUse
        // （对齐 Flutter v56 上传 SavedTeamSpec.purpose = team.purpose）。
        val spec = JSONObject()
            .put("team_uid", team.id)
            .put("team_name", team.name)
            // ADR-186：客户端修改时间（epoch ms）随 spec 上云——服务端原样存 team_build_spec_json，
            // 其他端拉取后据此判「谁更新」（服务端 updated_at 只是收到时刻，会被离线晚推送污染）。
            .put("updated_at_ms", if (team.updatedAt > 0) team.updatedAt * 1000 else System.currentTimeMillis())
            // 元数据（ADR-186）：旧实现只传 name/purpose/slots ⇒ 跨端同步后标签/描述/分享关联丢失。
            .put("tags", JSONArray().also { a -> team.tags.forEach { a.put(it) } })
            .put("description", team.description)
            .put("is_shared", team.isShared)
            .put("shared_lineup_id", team.sharedLineupId ?: JSONObject.NULL)
            .put("purpose", team.purpose)
            .put("resonance_magic", resonanceMagicName ?: JSONObject.NULL)
            .put("pack_family_id", ServerConfig.PACK_FAMILY_ID)
            .put("pack_version", ServerConfig.PACK_VERSION)
            .put("team_identity", identity)
            .put("pets", pets)
            .put("random_slots", randomSlots)
        // ADR-464 S2：game_script 透传（side-store 原文 → spec 对象；**不带 = 一次同步冲掉
        // Web 写入的剧本**，CORR-LINEUP-020 同型事故）。Android 无 UI 永不生成内容；
        // 坏 JSON 不入 spec（runCatching 拦，留警告日志）。
        val gameScriptRaw = loadGamescriptStore().optString(team.id, "")
        if (gameScriptRaw.isNotBlank()) {
            runCatching { spec.put("game_script", JSONObject(gameScriptRaw)) }
                .onFailure { Log.w("LoyShowdown", "[buildSavedTeamSpec] game_script 解析失败，跳过: $it") }
        }
        return spec
    }

    // ── 解析 ──

    /**
     * GET /teams 响应 → CloudTeam 列表。
     *
     * 解析优先级（ADR-186 修正）：**`team_build_spec` 优先**，`canonical_json` 回退——
     * spec 是客户端上传的原始契约（含 `iv_*` / `ball_type`），canonical 是服务端按 spec
     * 生成的派生视图（丢球种、技能只留名字）。旧实现只读 canonical ⇒ 跨端同步后个体值
     * 永远丢成 0，用户「改了配装另一边没变」的一半由此而来。
     */
    private fun parseCloudTeams(json: JsonObject): List<CloudTeam> {
        val teamsArr = json.getAsJsonArray("teams") ?: return emptyList()
        val result = mutableListOf<CloudTeam>()
        for (el in teamsArr) {
            val obj = el.asJsonObject
            val updatedAt = obj.get("updated_at")?.takeIf { !it.isJsonNull }?.asString
            val uidOuter = obj.get("team_uid")?.takeIf { !it.isJsonNull }?.asString

            // ① spec 优先（完整配装）
            val spec = obj.get("team_build_spec")?.takeIf { !it.isJsonNull }?.asJsonObject
            if (spec != null) {
                val uid = spec.get("team_uid")?.asString ?: uidOuter
                val clientMs = spec.get("updated_at_ms")?.takeIf { !it.isJsonNull }
                    ?.let { runCatching { it.asLong }.getOrNull() }
                val specTags = spec.getAsJsonArray("tags")?.mapNotNull { el ->
                    runCatching { el.asString }.getOrNull()?.takeIf { it.isNotBlank() }
                } ?: emptyList()
                val specDesc = spec.get("description")?.takeIf { !it.isJsonNull }?.asString.orEmpty()
                val specShared = spec.get("is_shared")?.takeIf { !it.isJsonNull }
                    ?.let { runCatching { it.asBoolean }.getOrNull() } == true
                val specSharedId = spec.get("shared_lineup_id")?.takeIf { !it.isJsonNull }?.asString
                if (uid != null) {
                    val randomSlots = mutableListOf<CloudRandomSlot>()
                    spec.getAsJsonArray("random_slots")?.forEach { rsEl ->
                        val rs = rsEl.asJsonObject
                        val idx = runCatching { rs.get("slot_index").asInt }.getOrNull() ?: return@forEach
                        randomSlots.add(
                            CloudRandomSlot(
                                slotIndex = idx,
                                randomType = rs.get("random_type")?.takeIf { !it.isJsonNull }?.asString,
                            )
                        )
                    }
                    val pets = mutableListOf<CloudPet>()
                    spec.getAsJsonArray("pets")?.forEach { petEl ->
                        val q = petEl.asJsonObject
                        val skillNames = mutableListOf<String>()
                        q.getAsJsonArray("skill_ids")?.forEach { sv ->
                            (runCatching { sv.asString }.getOrNull())
                                ?.takeIf { it.isNotBlank() }?.let { skillNames.add(it) }
                        }
                        pets.add(
                            CloudPet(
                                slotIndex = runCatching { q.get("slot_index").asInt }.getOrNull(),
                                formId = q.get("form_id")?.takeIf { !it.isJsonNull }?.asString,
                                petName = q.get("pet_name")?.takeIf { !it.isJsonNull }?.asString,
                                formName = q.get("form_name")?.takeIf { !it.isJsonNull }?.asString,
                                skillNames = skillNames,
                                natureName = q.get("nature_name")?.takeIf { !it.isJsonNull }?.asString,
                                bloodline = q.get("bloodline")?.takeIf { !it.isJsonNull }?.asString,
                                ivs = listOf(
                                    intOf(q, "iv_hp"), intOf(q, "iv_attack"), intOf(q, "iv_magic_attack"),
                                    intOf(q, "iv_defense"), intOf(q, "iv_magic_defense"), intOf(q, "iv_speed"),
                                ),
                                ballType = q.get("ball_type")?.takeIf { !it.isJsonNull }?.asString,
                                gameBaseConfId = q.get("game_base_conf_id")
                                    ?.takeIf { !it.isJsonNull }
                                    ?.let { runCatching { it.asInt }.getOrNull() },
                            )
                        )
                    }
                    result.add(
                        CloudTeam(
                            teamUid = uid,
                            teamName = spec.get("team_name")?.takeIf { !it.isJsonNull }?.asString
                                ?: obj.get("team_name")?.takeIf { !it.isJsonNull }?.asString
                                ?: "未命名队伍",
                            pets = pets,
                            randomSlots = randomSlots,
                            updatedAt = updatedAt,
                            clientUpdatedAt = clientMs,
                            resonanceMagic = spec.get("resonance_magic")
                                ?.takeIf { !it.isJsonNull }?.asString,
                            purpose = spec.get("purpose")?.takeIf { !it.isJsonNull }?.asString
                                ?: ServerConfig.TEAM_PURPOSE_SELF_USE,
                            tags = specTags,
                            description = specDesc,
                            isShared = specShared,
                            sharedLineupId = specSharedId,
                            // ADR-464 S2：game_script 原样透传（有键才动本地副本：对象=存、null=删；
                            // 无键=旧客户端，不动——防止旧副本被误清）
                            gameScriptPresent = spec.has("game_script"),
                            gameScriptJson = spec.get("game_script")
                                ?.takeIf { !it.isJsonNull }
                                ?.let { runCatching { it.toString() }.getOrNull() },
                        )
                    )
                    continue
                }
            }

            // ② canonical_json 回退
            val canonicalStr = obj.get("canonical_json")?.takeIf { !it.isJsonNull }?.asString
            if (canonicalStr != null) {
                try {
                    val canonical = com.google.gson.JsonParser.parseString(canonicalStr).asJsonObject
                    val uid = canonical.get("team_uid")?.asString ?: uidOuter ?: continue
                    val name = canonical.get("name")?.asString ?: "未命名队伍"
                    val pets = mutableListOf<CloudPet>()
                    canonical.getAsJsonArray("slots")?.forEach { slotEl ->
                        val sl = slotEl.asJsonObject
                        val skillNames = mutableListOf<String>()
                        sl.getAsJsonArray("skills")?.forEach { sk ->
                            sk.asJsonObject.get("name")?.asString?.takeIf { it.isNotBlank() }
                                ?.let { skillNames.add(it) }
                        }
                        val iv = sl.get("iv")?.takeIf { !it.isJsonNull }?.asJsonObject
                        pets.add(
                            CloudPet(
                                formId = sl.get("form_uid")?.asString,
                                petName = sl.get("pet_name")?.asString,
                                formName = sl.get("form_name")?.asString,
                                skillNames = skillNames,
                                natureName = sl.get("nature")?.asString,
                                bloodline = sl.get("bloodline")?.asString,
                                ivs = listOf(
                                    intOf(iv, "hp"), intOf(iv, "attack"), intOf(iv, "magic_attack"),
                                    intOf(iv, "defense"), intOf(iv, "magic_defense"), intOf(iv, "speed"),
                                ),
                            )
                        )
                    }
                    result.add(
                        CloudTeam(
                            teamUid = uid,
                            teamName = name,
                            pets = pets,
                            updatedAt = updatedAt,
                            resonanceMagic = canonical.get("resonance_magic")
                                ?.takeIf { !it.isJsonNull }?.asString,
                            purpose = canonical.get("purpose")?.takeIf { !it.isJsonNull }?.asString
                                ?: ServerConfig.TEAM_PURPOSE_SELF_USE,
                        )
                    )
                } catch (_: Exception) {
                    // canonical 解析失败：跳过该队（spec 分支已先尝试）
                }
            }
        }
        Log.d("LoyShowdown", "[TeamSyncRepository.parseCloudTeams] 解析队伍数: count=${result.size}")
        return result
    }

    /** 可空 JSON 对象取整（缺省 0）。 */
    private fun intOf(obj: JsonObject?, key: String): Int =
        obj?.get(key)?.takeIf { !it.isJsonNull }?.let { runCatching { it.asInt }.getOrNull() } ?: 0

    /**
     * 宽松映射：云端精灵 → 本地种子库形态。
     * 优先 form_uid 精确匹配（云端 form_id 回退形态即 formUid）；
     * 失败按 pet_name + form_name 名称兜底；再失败仅按 pet_name。
     */
    private suspend fun matchForm(
        pet: CloudPet,
        allPets: List<com.loyshowdown.core.data.model.PetForm>,
    ): com.loyshowdown.core.data.model.PetForm? {
        // ① form_uid 精确匹配（同端 round-trip 稳定；跨端 uid 算法不同则不中）
        pet.formId?.let { fid ->
            allPets.firstOrNull { it.id == fid }?.let {
                Log.d("LoyShowdown", "[TeamSyncRepository.matchForm] 匹配方式: 精确匹配 form_uid=$fid")
                return it
            }
        }
        // ② 游戏原始 ID（跨端唯一、不可伪造；Web/Android 上传都带）
        pet.gameBaseConfId?.takeIf { it > 0 }?.let { gid ->
            runCatching { petRepository.getPetByGameId(gid) }.getOrNull()?.let {
                Log.d("LoyShowdown", "[TeamSyncRepository.matchForm] 匹配方式: game_base_conf_id=$gid")
                return it
            }
        }
        // ② 名称 + 形态名兜底
        pet.petName?.let { name ->
            val byName = allPets.filter { it.petName == name }
            val formName = pet.formName.orEmpty()
            if (formName.isNotBlank()) {
                byName.firstOrNull { it.formName == formName }?.let {
                    Log.d("LoyShowdown", "[TeamSyncRepository.matchForm] 匹配方式: 名称兜底 petName=$name, formName=$formName")
                    return it
                }
            }
            // ③ 仅名称（取第一条命中）
            byName.firstOrNull()?.let {
                Log.d("LoyShowdown", "[TeamSyncRepository.matchForm] 匹配方式: 仅名称兜底 petName=$name")
                return it
            }
        }
        Log.d("LoyShowdown", "[TeamSyncRepository.matchForm] 匹配失败")
        return null
    }
}