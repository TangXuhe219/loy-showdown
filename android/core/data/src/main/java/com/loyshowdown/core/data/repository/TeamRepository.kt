package com.loyshowdown.core.data.repository

import android.app.Application
import android.content.Context
import com.loyshowdown.core.data.model.Team
import com.loyshowdown.core.data.model.TeamSlot
import java.io.File
import javax.inject.Inject
import javax.inject.Singleton
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext
import uniffi.loy_showdown_ffi.FfiTeam
import uniffi.loy_showdown_ffi.FfiTeamSlot
import android.util.Log

/**
 * 队伍数据仓库。
 *
 * Phase 2 队伍持久化迁移（2026-08-14）：
 * 主存储从 SharedPreferences 切换为 Rust Core 管理的可写 SQLite（filesDir/teams.db），
 * 前端一致经 UniFFI 调用（符合 L1-013：前端不直接操作 DB / 文件）。
 *
 * 数据流（双保险，符合项目关键逻辑兜底约定）：
 * 1. 写入始终走 Rust（失败抛异常，由 ViewModel 提示，不回退 SP 避免双写脏数据）
 * 2. 读取优先 Rust；Rust 异常时回退读旧 SharedPreferences（兼容历史版本数据）
 * 3. 一次性迁移：首次外检发现 SP 有旧队伍而 Rust 库为空时，自动迁移到 teams.db
 *
 * 账号隔离（2026-08-25 · ADR-028 第二部分，对齐 Flutter v56）：
 * - 保存：account_id = 当前登录账号（未登录 null）
 * - 列表：已登录 → 当前账号 OR NULL（旧数据兼容）；未登录 → 全部
 * - 回填：initialize 时若已登录，将 account_id IS NULL 的队伍回填当前账号（不阻断）
 *
 * 说明：FFI 顶层函数（saveTeam/loadTeam/deleteTeam/listTeams 等）与本类
 *  suspend 方法同名，故一律用全限定名 uniffi.loy_showdown_ffi.* 调用，避免歧义。
 *
 * ✅ 符合 L1-013（统一经 Rust Core 接口）、L2-015~018（Kotlin 编码：协程 IO、单一职责）
 */
@Singleton
class TeamRepository @Inject constructor(
    private val application: Application,
    private val authRepository: AuthRepository,
) {

    // 旧版 SharedPreferences 存储（读兜底 + 一次性迁移数据源）
    private val legacyPrefs = application.getSharedPreferences("teams", Context.MODE_PRIVATE)

    /**
     * 旧版队伍补充元数据 prefs（2026-08-23 引入 → 2026-08-25 ADR-028 废除兜底）。
     *
     * Rust FfiTeam 已补共鸣魔法/标签/描述/公开/账号 5 字段（teams 表新增 5 列），
     * 本 prefs 仅作**一次性迁移数据源**：initialize() 中 migrateMetaOnce() 将既有
     * `team_meta_${teamId}` 数据并入 Rust teams.db 后按 key 清除；迁移完成即废弃。
     */
    private val metaPrefs = application.getSharedPreferences("teams_meta", Context.MODE_PRIVATE)

    /** teams.db 绝对路径（Rust 可写库，与只读种子库分离）。 */
    private val teamDbPath: String
        get() = File(application.filesDir, "teams.db").absolutePath

    /** Rust 队伍库是否已初始化（惰性，成功后才为 true）。 */
    private var teamDbReady = false

    /**
     * 初始化 Rust 队伍库（cret 建表），并执行一次性旧数据迁移。
     * 幂等：仅首次生效；必须在线程池调用（内部含 FFI + IO）。
     */
    suspend fun initialize() {
        withContext(Dispatchers.IO) {
            if (teamDbReady) {
                Log.d("LoyShowdown", "[TeamRepository.initialize] 已初始化，跳过")
                return@withContext
            }
            Log.i("LoyShowdown", "[TeamRepository.initialize] 开始初始化 Rust 队伍库")
            try {
                uniffi.loy_showdown_ffi.initTeamDb(teamDbPath)
                teamDbReady = true
                migrateLegacyOnce()
                migrateMetaOnce()
                backfillAccountId()
                Log.i("LoyShowdown", "[TeamRepository.initialize] 初始化完成")
            } catch (e: Exception) {
                // Rust 不可用（.so 缺失 / teams.db 无法创建）：保留 SP 兜底读
                teamDbReady = false
                Log.e("LoyShowdown", "[TeamRepository.initialize] 初始化异常: $e")
            }
        }
    }

    /**
     * 一次性迁移：Rust 库为空 且 SP 有旧队伍 → 逐条写入 teams.db。
     * 仅迁移一次（Rust 库非空即跳过）；迁移成功后立即从 SP 读取，保留 SP 不动
     * （SP 仍作为读兜底，不删旧数据，避免迁移后无路可退）。
     */
    private fun migrateLegacyOnce() {
        if (!teamDbReady) return
        // Rust 库已存在队伍（含用户已在 Rust 侧保存的场景）→ 跳过迁移
        if (listTeamsUnchecked().isNotEmpty()) return

        val legacyKeys = legacyPrefs.all.keys.toList()
        if (legacyKeys.isEmpty()) return

        for (key in legacyKeys) {
            val jsonStr = legacyPrefs.getString(key, null) ?: continue
            val team = parseLegacyJson(key, jsonStr) ?: continue
            try {
                // 迁移写入归属当前账号（未登录为 null，对齐账号隔离保存语义）
                saveTeamUnchecked(toFfiTeam(team, authRepository.currentAccountId()))
            } catch (e: Exception) {
                // 单条迁移失败不阻断其余（数据可以之后手动重建）
            }
        }
    }

    /**
     * 保存队伍（写入 Rust teams.db，含 ADR-028 元数据 + 账号归属）。Rust 失败抛异常，由调用方提示。
     *
     * ADR-186：**统一在仓储盖 `updatedAt` 当前时刻**（单点，L1-016）——调用方传什么时间都不算数。
     * 跨端合并靠它判「本地是否比云端新」；漏盖会让本地编辑永远输给云端旧副本。
     */
    suspend fun saveTeam(team: Team) {
        withContext(Dispatchers.IO) {
            ensureReady()
            val stamped = team.copy(updatedAt = System.currentTimeMillis() / 1000)
            Log.d(
                "LoyShowdown",
                "[TeamRepository.saveTeam] 保存队伍: ${team.name}, 槽位数: count=${team.slots.size}, " +
                    "标脏: ${team.isDirty}, updatedAt=${stamped.updatedAt}",
            )
            saveTeamUnchecked(toFfiTeam(stamped, authRepository.currentAccountId()))
        }
    }

    /**
     * 保存队伍且不标脏（云端恢复专用）。
     * Rust save_team_synced 将 is_dirty 置 0，避免刚恢复的队伍被再次上传。
     *
     * **发布状态必须保留本机值**（B23 二批 · 2026-11-02 实机发现）：`publish_state` /
     * `last_publish_error` / `last_publish_at_ms` 记录的是**本机上一次发布尝试**的结果，
     * 云端不存储也无从提供；而云端恢复会重建整条 Team（字段缺省 = `none`），
     * 若不在此保留，每次同步都会把刚写入的 `ok` / `failed` 冲回 `none`，
     * 徽标与失败原因直接消失（实机：发布成功后 publish_state 仍为 none）。
     */
    suspend fun saveTeamSynced(team: Team) {
        withContext(Dispatchers.IO) {
            ensureReady()
            val existing = runCatching { loadTeamUnchecked(team.id)?.toTeam() }.getOrNull()
            val merged = if (existing != null) {
                team.copy(
                    publishState = existing.publishState,
                    lastPublishError = existing.lastPublishError,
                    lastPublishAtMs = existing.lastPublishAtMs,
                )
            } else {
                team
            }
            Log.d("LoyShowdown", "[TeamRepository.saveTeamSynced] 保存(不标脏): ${merged.name}")
            uniffi.loy_showdown_ffi.saveTeamSynced(toFfiTeam(merged, authRepository.currentAccountId()))
        }
    }

    /** 按 ID 加载队伍；Rust 失败回退读旧 SharedPreferences。元数据来自 Rust 主存储（ADR-028）。 */
    suspend fun loadTeam(id: String): Team? {
        return withContext(Dispatchers.IO) {
            try {
                ensureReady()
                loadTeamUnchecked(id)?.toTeam()
            } catch (e: Exception) {
                parseLegacyJson(id, legacyPrefs.getString(id, null))
            }
        }
    }

    /**
     * 加载所有队伍（账号隔离过滤，对齐 Flutter teamListProvider v56 语义）：
     * - 已登录：account_id = 当前账号 OR NULL（旧数据/离线数据兼容）；
     * - 未登录：全部。
     * Rust 失败回退读旧 SharedPreferences 全量。元数据来自 Rust 主存储（ADR-028）。
     */
    suspend fun loadAllTeams(): List<Team> {
        return withContext(Dispatchers.IO) {
            try {
                ensureReady()
                val currentAccountId = authRepository.currentAccountId()
                val teams = listTeamsUnchecked()
                    .filter { it.isVisibleFor(currentAccountId) }
                    .map { it.toTeam() }
                Log.d("LoyShowdown", "[TeamRepository.loadAllTeams] 加载数量: count=${teams.size}")
                teams
            } catch (e: Exception) {
                val legacyTeams = legacyPrefs.all.keys.mapNotNull { key ->
                    parseLegacyJson(key, legacyPrefs.getString(key, null))
                }
                Log.d("LoyShowdown", "[TeamRepository.loadAllTeams] 回退 SP 加载数量: count=${legacyTeams.size}")
                legacyTeams
            }
        }
    }

    /** 账号隔离可见性：未登录看全部；已登录看「当前账号 OR NULL（旧数据）」。 */
    private fun FfiTeam.isVisibleFor(currentAccountId: String?): Boolean =
        currentAccountId == null || accountId == null || accountId == currentAccountId

    /** 删除队伍（级联删除槽位数据 + 待上报删除 UID）。Rust 失败抛异常。 */
    suspend fun deleteTeam(id: String) {
        withContext(Dispatchers.IO) {
            ensureReady()
            Log.d("LoyShowdown", "[TeamRepository.deleteTeam] 删除队伍 ID: $id")
            deleteTeamUnchecked(id)
        }
    }

    // ── 私有辅助：Rust FFI（Unchecked = 调用方已 ensureReady / 捕获异常） ──

    private fun ensureReady() {
        if (!teamDbReady) {
            // 惰性补偿：若 ViewModel 未显式 initialize，这里兜底初始化一次
            try {
                uniffi.loy_showdown_ffi.initTeamDb(teamDbPath)
                migrateLegacyOnce()
                migrateMetaOnce()
                backfillAccountId()
                teamDbReady = true
            } catch (e: Exception) {
                throw IllegalStateException("Rust 队伍库不可用: ${e.message}", e)
            }
        }
    }

    private fun saveTeamUnchecked(team: FfiTeam): Boolean =
        uniffi.loy_showdown_ffi.saveTeam(team)

    private fun loadTeamUnchecked(id: String): FfiTeam? =
        uniffi.loy_showdown_ffi.loadTeam(id)

    private fun listTeamsUnchecked(): List<FfiTeam> =
        uniffi.loy_showdown_ffi.listTeams()

    private fun deleteTeamUnchecked(id: String): Boolean =
        uniffi.loy_showdown_ffi.deleteTeam(id)

    // ── 补充元数据一次性迁移（ADR-028：prefs 兜底 → Rust teams.db 主存储） ──

    /**
     * 旧版队伍补充元数据（对齐 Flutter Team.resonanceMagic / tags / description / isShared；
     * 2026-08-25 起 Rust FfiTeam 已含这 4 字段，本类仅用于解析旧 prefs 迁移）。
     */
    private data class TeamMeta(
        /** 共鸣魔法道具 ID（null = 未携带）。 */
        val resonanceMagicItemId: Int? = null,
        /** 队伍标签。 */
        val tags: List<String> = emptyList(),
        /** 队伍描述。 */
        val description: String = "",
        /** 是否公开阵容。 */
        val isShared: Boolean = false,
    ) {
        /** 是否全默认（无元数据，无需迁移）。 */
        fun isEmpty(): Boolean =
            resonanceMagicItemId == null && tags.isEmpty() && description.isEmpty() && !isShared
    }

    /**
     * 一次性迁移：把旧 `teams_meta` prefs 数据并入 Rust teams.db（ADR-028）。
     *
     * - 逐条读取 `team_meta_${teamId}` → 该队伍在 Rust 存在则带元数据重存 → 删除该 key；
     * - 队伍不存在（元数据孤儿）保留 key 不动（队伍后续云端恢复时仍可命中）；
     * - 迁移失败单条跳过（不影响其余），幂等：已清除的 key 不再处理。
     */
    private fun migrateMetaOnce() {
        if (!teamDbReady) return
        val keys = metaPrefs.all.keys.filter { it.startsWith("team_meta_") }
        if (keys.isEmpty()) return
        var migrated = 0
        for (key in keys) {
            val teamId = key.removePrefix("team_meta_")
            val meta = parseTeamMetaJson(metaPrefs.getString(key, null)) ?: continue
            if (meta.isEmpty()) {
                // 全默认记录无价值，直接清除
                metaPrefs.edit().remove(key).apply()
                continue
            }
            val existing = loadTeamUnchecked(teamId) ?: continue
            saveTeamUnchecked(existing.withMeta(meta))
            metaPrefs.edit().remove(key).apply()
            migrated++
        }
        if (migrated > 0) {
            Log.i("LoyShowdown", "[TeamRepository.migrateMetaOnce] 迁移补充元数据: 数量=$migrated")
        }
    }

    /** 解析旧 prefs 元数据 JSON（无记录/解析失败 → null）。 */
    private fun parseTeamMetaJson(jsonStr: String?): TeamMeta? {
        if (jsonStr.isNullOrBlank()) return null
        return try {
            val json = org.json.JSONObject(jsonStr)
            TeamMeta(
                resonanceMagicItemId = if (json.has("resonanceMagicItemId") && !json.isNull("resonanceMagicItemId")) {
                    json.getInt("resonanceMagicItemId")
                } else null,
                tags = json.optJSONArray("tags")?.let { arr ->
                    (0 until arr.length()).map { arr.optString(it) }
                } ?: emptyList(),
                description = json.optString("description"),
                isShared = json.optBoolean("isShared"),
            )
        } catch (e: Exception) {
            Log.w("LoyShowdown", "[TeamRepository.parseTeamMetaJson] 解析失败: $e")
            null
        }
    }

    /** 把旧元数据合并进 FfiTeam（元数据为准；账号/用途/分享关联保留原值）。 */
    private fun FfiTeam.withMeta(meta: TeamMeta): FfiTeam = FfiTeam(
        id = id,
        name = name,
        slots = slots,
        isDirty = isDirty,
        updatedAt = updatedAt,
        resonanceMagicItemId = meta.resonanceMagicItemId?.toLong(),
        tags = tagsToJson(meta.tags),
        description = meta.description,
        isShared = meta.isShared,
        accountId = accountId,
        purpose = purpose,
        sharedLineupId = sharedLineupId,
        // B23 二批：发布状态保留原值（元数据合并只覆盖 meta 字段）。
        publishState = publishState,
        lastPublishError = lastPublishError,
        lastPublishAtMs = lastPublishAtMs,
    )

    /**
     * 账号归属回填（对齐 Flutter v56 迁移：`UPDATE teams SET account_id = 当前账号 WHERE NULL`）。
     * initialize 时若已登录自动调用：account_id IS NULL 的队伍归属当前账号。
     *
     * 说明：回填走 save_team（标脏=1）→ 下次增量上传把归属同步到服务端（幂等 upsert 无害），
     * 等价 Flutter 回填后数据随下次上传带上 account_id。
     */
    private fun backfillAccountId() {
        if (!teamDbReady) return
        val currentAccountId = authRepository.currentAccountId() ?: return
        var backfilled = 0
        listTeamsUnchecked().forEach { team ->
            if (team.accountId == null) {
                saveTeamUnchecked(team.copy(accountId = currentAccountId))
                backfilled++
            }
        }
        if (backfilled > 0) {
            Log.i("LoyShowdown", "[TeamRepository.backfillAccountId] 回填账号归属: 数量=$backfilled")
        }
    }

    /** 标签列表 → JSON 数组字符串（对齐 Rust pet_builds.tags / FfiTeam.tags 存储格式）。 */
    private fun tagsToJson(tags: List<String>): String =
        org.json.JSONArray(tags).toString()

    /** JSON 数组字符串 → 标签列表（解析失败/空 → 空列表）。 */
    private fun tagsFromJson(json: String?): List<String> {
        if (json.isNullOrBlank()) return emptyList()
        return try {
            val arr = org.json.JSONArray(json)
            (0 until arr.length()).map { arr.optString(it) }
        } catch (e: Exception) {
            emptyList()
        }
    }

    // ── 模型转换 ──

    /**
     * Kotlin Team → FfiTeam（槽位压缩：空槽也保留索引，Rust 按序写入）。
     *
     * 个体值/咕噜球（2026-08-23）：Rust FfiTeamSlot 无 iv_* / ball_type 字段，
     * 将槽位 ivHp..ivSpeed 与 ballType 写入 canonicalJson 通道（Rust team_slots
     * canonical_json 列原样存取），loadTeam 解析回 TeamSlot 字段。
     *
     * 账号隔离（2026-08-25 · ADR-028 第二部分）：account_id = 当前登录账号（未登录 null），
     * 对齐 Flutter v56 保存语义；purpose / sharedLineupId 同步写入主存储。
     */
    private fun toFfiTeam(team: Team, accountId: String?): FfiTeam {
        val hasCanonical = team.slots.any { it.canonicalJson != null }
        Log.d("LoyShowdown", "[TeamRepository.toFfiTeam] 转换: 队伍名=${team.name}, 有 canonicalJson=$hasCanonical")
        return FfiTeam(
            id = team.id,
            name = team.name,
            slots = team.slots.map { slot ->
                FfiTeamSlot(
                    petFormUid = slot.petFormId,
                    // 空位保留（2026-08-24）：skills 可能含 0 哨兵（空位），FFI 边界过滤——
                    // Rust 战斗侧消费紧凑技能列表，含 0 会污染战斗；空位结构存 canonicalJson。
                    skills = slot.skills.filter { it > 0 }.map { it.toLong() },
                    nature = slot.nature,
                    bloodline = slot.bloodline,
                    canonicalJson = slotToCanonicalJson(slot),
                    slotType = slot.slotType,
                    randomType = slot.randomType,
                )
            },
            isDirty = team.isDirty,
            // ADR-186：本地修改时间（秒）。saveTeam 由仓储统一盖当前时刻；
            // saveTeamSynced 原样透传（云端行时间），合并比较才有可靠版本令牌。
            updatedAt = team.updatedAt,
            // ADR-028（2026-08-25）：补充元数据入 Rust 主存储——共鸣魔法/标签/描述/公开。
            resonanceMagicItemId = team.resonanceMagicItemId?.toLong(),
            tags = tagsToJson(team.tags),
            description = team.description,
            isShared = team.isShared,
            // 账号隔离（2026-08-25）：保存写当前账号；未登录 null（对齐 Flutter v56）。
            accountId = accountId,
            // 契约完整对齐（2026-08-25）：purpose / sharedLineupId 随主存储读写。
            purpose = team.purpose,
            sharedLineupId = team.sharedLineupId,
            // B23 二批（ADR-234）：发布状态三列随主存储读写（真值在 Rust，Kotlin 只透传）。
            publishState = team.publishState,
            lastPublishError = team.lastPublishError,
            lastPublishAtMs = team.lastPublishAtMs,
        )
    }

    /** FfiTeam → Kotlin Team（Rust 只返回非空槽，展开回固定 6 槽，缺省为空）。 */
    private fun FfiTeam.toTeam(): Team {
        val slotsFull = List(6) { TeamSlot() }.toMutableList()
        slots.forEachIndexed { index, slot ->
            if (index in 0..5) {
                val extras = parseSlotCanonical(slot.canonicalJson)
                slotsFull[index] = TeamSlot(
                    petFormId = slot.petFormUid,
                    // 技能槽位：优先 canonicalJson（含 0 空位哨兵，空位保留）；旧数据无 → FFI 紧凑列表兜底。
                    skills = extras.skillsSlots ?: slot.skills.map { it.toInt() },
                    // 原游戏技能 ID / 精灵 ID（2026-08-27 导出保真；旧数据无 → null）。
                    gameSkillIds = extras.gameSkillIds,
                    gameBaseConfId = extras.gameBaseConfId,
                    nature = slot.nature,
                    bloodline = slot.bloodline,
                    // 旧库/旧数据无 slot_type → 默认 normal（读取兼容，双兜底）
                    slotType = slot.slotType.ifBlank { "normal" },
                    randomType = slot.randomType,
                    // 个体值/咕噜球从 canonicalJson 解析（Rust 无独立字段，读兼容兜底 0/null）
                    ivHp = extras.ivHp,
                    ivAttack = extras.ivAttack,
                    ivMagicAttack = extras.ivMagicAttack,
                    ivDefense = extras.ivDefense,
                    ivMagicDefense = extras.ivMagicDefense,
                    ivSpeed = extras.ivSpeed,
                    ballType = extras.ballType,
                )
            }
        }
        val result = Team(
            id = id,
            name = name,
            slots = slotsFull,
            isDirty = isDirty,
            updatedAt = updatedAt,
            // ADR-028（2026-08-25）：元数据直接来自 Rust 主存储（替代原 prefs 兜底合并）。
            resonanceMagicItemId = resonanceMagicItemId?.toInt(),
            tags = tagsFromJson(tags),
            description = description,
            isShared = isShared,
            // 契约完整对齐（2026-08-25）：账号归属 / 用途 / 分享阵容 ID 映射回模型。
            purpose = purpose,
            sharedLineupId = sharedLineupId,
            accountId = accountId,
            // B23 二批（ADR-234）：发布状态三列直读主存储（旧库 ALTER 默认 none）。
            publishState = publishState,
            lastPublishError = lastPublishError,
            lastPublishAtMs = lastPublishAtMs,
        )
        val nonEmptySlots = result.slots.count { it.petFormId != null }
        Log.d("LoyShowdown", "[TeamRepository.FfiTeam.toTeam] 转换: 队伍名=$name, 槽位数: count=$nonEmptySlots")
        return result
    }

    // ── canonicalJson 通道（Rust FfiTeamSlot 无 iv_*/ball_type/skills 空位结构，见上） ──

    /** canonicalJson 解析结果（纯数据，缺省为 0/null；skillsSlots = null 表示无数据走 FFI 兜底）。 */
    private data class SlotCanonical(
        val ivHp: Int = 0,
        val ivAttack: Int = 0,
        val ivMagicAttack: Int = 0,
        val ivDefense: Int = 0,
        val ivMagicDefense: Int = 0,
        val ivSpeed: Int = 0,
        val ballType: String? = null,
        /** 技能槽位数组（含 0 空位哨兵，顺序即槽位；null = canonical 无 skills 数据）。 */
        val skillsSlots: List<Int>? = null,
        /** 原游戏技能 ID（4 槽位，0=空位；null=无数据，2026-08-27 导出保真）。 */
        val gameSkillIds: List<Int>? = null,
        /** 原游戏精灵 baseConfId（null=无数据，2026-08-27 导出保真）。 */
        val gameBaseConfId: Int? = null,
    )

    /**
     * 槽位 → canonicalJson（写通道）：在既有 canonical（如有）基础上合并
     * iv_* / ball_type / skills 键（key 命名对齐 Flutter team_members 列与 SavedTeamSpec）。
     * 槽位无附加数据（全 0 个体值 + 无咕噜球 + 无技能）时返回原值（通常为 null，避免 DB 噪音）。
     *
     * 2026-08-24：新增 skills 数组（含 0 空位哨兵，顺序即槽位）——技能空位保留的持久化通道
     * （FFI skills 仅紧凑列表，空位结构经本字段存取）。
     */
    private fun slotToCanonicalJson(slot: TeamSlot): String? {
        // 旧 canonical 是否已含 skills 键（移除全部技能后 skills=[] 也需写入以清除残留空位）。
        val hadSkills = slot.canonicalJson?.let { c ->
            try { org.json.JSONObject(c).has("skills") } catch (e: Exception) { false }
        } ?: false
        val hasData = slot.petFormId != null && (
            slot.ivHp > 0 || slot.ivAttack > 0 || slot.ivMagicAttack > 0 ||
                slot.ivDefense > 0 || slot.ivMagicDefense > 0 || slot.ivSpeed > 0 ||
                slot.ballType != null || slot.skills.isNotEmpty() || hadSkills
            )
        if (!hasData) return slot.canonicalJson
        val json = if (slot.canonicalJson.isNullOrBlank()) {
            org.json.JSONObject()
        } else {
            try {
                org.json.JSONObject(slot.canonicalJson)
            } catch (e: Exception) {
                org.json.JSONObject()
            }
        }
        json.put("iv_hp", slot.ivHp)
        json.put("iv_attack", slot.ivAttack)
        json.put("iv_magic_attack", slot.ivMagicAttack)
        json.put("iv_defense", slot.ivDefense)
        json.put("iv_magic_defense", slot.ivMagicDefense)
        json.put("iv_speed", slot.ivSpeed)
        if (slot.ballType != null) {
            json.put("ball_type", slot.ballType)
        } else {
            json.remove("ball_type")
        }
        // 技能槽位数组（含 0 空位哨兵；与 Flutter team_members 的 skillSlots 空位语义对齐）。
        json.put("skills", org.json.JSONArray(slot.skills))
        // 2026-08-27（导出保真）：原游戏技能 ID / 精灵 ID 持久化（映射缺失/错误时导出仍可还原）。
        if (slot.gameSkillIds != null) {
            json.put("game_skill_ids", org.json.JSONArray(slot.gameSkillIds))
        } else {
            json.remove("game_skill_ids")
        }
        if (slot.gameBaseConfId != null) {
            json.put("game_base_conf_id", slot.gameBaseConfId)
        } else {
            json.remove("game_base_conf_id")
        }
        return json.toString()
    }

    /** canonicalJson → 槽位 IV/咕噜球/技能槽位（读通道；解析失败/无数据 → 全默认兜底）。 */
    private fun parseSlotCanonical(canonicalJson: String?): SlotCanonical {
        if (canonicalJson.isNullOrBlank()) return SlotCanonical()
        return try {
            val json = org.json.JSONObject(canonicalJson)
            SlotCanonical(
                ivHp = json.optInt("iv_hp"),
                ivAttack = json.optInt("iv_attack"),
                ivMagicAttack = json.optInt("iv_magic_attack"),
                ivDefense = json.optInt("iv_defense"),
                ivMagicDefense = json.optInt("iv_magic_defense"),
                ivSpeed = json.optInt("iv_speed"),
                // "None"/"none" 视为未指定（与 BallType.None 语义一致，统一为 null）
                ballType = json.optString("ball_type").ifBlank { null }
                    ?.takeUnless { it.equals("none", ignoreCase = true) },
                // 技能槽位数组（含 0 空位；无 skills 键 → null，由调用方回退 FFI 紧凑列表）。
                skillsSlots = json.optJSONArray("skills")?.let { arr ->
                    (0 until arr.length()).map { i -> arr.optInt(i) }
                },
                // 原游戏技能 ID / 精灵 ID（2026-08-27 导出保真；无键 → null 读兼容）。
                gameSkillIds = json.optJSONArray("game_skill_ids")?.let { arr ->
                    (0 until arr.length()).map { i -> arr.optInt(i) }
                },
                gameBaseConfId = if (json.has("game_base_conf_id")) {
                    json.optInt("game_base_conf_id")
                } else null,
            )
        } catch (e: Exception) {
            Log.w("LoyShowdown", "[TeamRepository.parseSlotCanonical] 解析槽位 canonicalJson 失败: $e")
            SlotCanonical()
        }
    }

    /** 解析旧 SharedPreferences 的 JSON 队伍（容错：坏数据返回 null）。 */
    private fun parseLegacyJson(id: String, jsonStr: String?): Team? {
        if (jsonStr.isNullOrBlank()) return null
        return try {
            val json = org.json.JSONObject(jsonStr)
            val slotsArray = json.optJSONArray("slots")
            val slots = if (slotsArray != null) {
                (0 until slotsArray.length()).map { i ->
                    val slotJson = slotsArray.getJSONObject(i)
                    val skillsArray = slotJson.optJSONArray("skills")
                    TeamSlot(
                        petFormId = if (slotJson.has("petFormId")) {
                            slotJson.getString("petFormId")
                        } else null,
                        skills = if (skillsArray != null) {
                            (0 until skillsArray.length()).map { skillsArray.getInt(it) }
                        } else emptyList(),
                        nature = slotJson.optString("nature").ifEmpty { null },
                        bloodline = slotJson.optString("bloodline").ifEmpty { null },
                    )
                }
            } else {
                List(6) { TeamSlot() }
            }
            Team(
                id = json.optString("id", id),
                name = json.optString("name", id),
                slots = slots,
            )
        } catch (e: Exception) {
            null
        }
    }
}