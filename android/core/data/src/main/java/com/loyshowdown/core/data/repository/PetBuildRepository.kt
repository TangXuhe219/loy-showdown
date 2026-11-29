package com.loyshowdown.core.data.repository

import android.app.Application
import android.content.Context
import com.loyshowdown.core.data.model.PetBuild
import javax.inject.Inject
import javax.inject.Singleton
import uniffi.loy_showdown_ffi.FfiPetBuild
import uniffi.loy_showdown_ffi.initTeamDb
import uniffi.loy_showdown_ffi.savePetBuild
import uniffi.loy_showdown_ffi.savePetBuildSynced
import uniffi.loy_showdown_ffi.loadPetBuild
import uniffi.loy_showdown_ffi.listPetBuilds
import uniffi.loy_showdown_ffi.deletePetBuild
import android.util.Log
import java.io.File
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext

/**
 * 精灵配置仓库（Rust Core teams.db 持久化）。
 *
 * 替代原 SharedPreferences 实现，数据写入 Rust Core 管理的 SQLite。
 * 双保险：Rust 异常时回退读旧 SharedPreferences。
 *
 * 2026-08-25（ADR-028 第三部分）：
 * - ball_type 并入主存储（FfiPetBuild.ballType），移除原 "pet_builds_ball" prefs 双写；
 * - account_id 账号隔离：save 写入当前登录账号（对齐 TeamRepository），
 *   getAll/getById 按账号可见性过滤（未登录可见全部离线数据；已登录仅见本账号 + 离线数据）；
 * - is_dirty 云同步脏标记：本地 save 强制标脏，云端恢复经 [saveSynced] 不标脏。
 *
 * ✅ 符合 L1-013（前端不直接触库，经 Rust Core）
 */
@Singleton
class PetBuildRepository @Inject constructor(
    private val application: Application,
    private val authRepository: AuthRepository,
) {

    private var initialized = false

    /** 初始化 teams.db（首次调用建表，幂等；统一在 IO 线程执行，禁止主线程触碰 UniFFI/SQLite）。 */
    suspend fun initialize() = withContext(Dispatchers.IO) {
        if (initialized) {
            Log.d("LoyShowdown", "[PetBuildRepository.initialize] 已初始化，跳过")
            return@withContext
        }
        Log.i("LoyShowdown", "[PetBuildRepository.initialize] 开始初始化 teams.db")
        val dbPath = File(application.filesDir, "teams.db").absolutePath
        initTeamDb(dbPath)
        initialized = true
        Log.i("LoyShowdown", "[PetBuildRepository.initialize] 初始化完成")
    }

    /** 获取当前账号可见的全部配置（账号隔离过滤）。 */
    suspend fun getAll(): List<PetBuild> = withContext(Dispatchers.IO) {
        initialize()
        try {
            val currentAccountId = authRepository.currentAccountId()
            val builds = listPetBuilds().map { it.toPetBuild() }
                .filter { it.isVisibleFor(currentAccountId) }
            Log.d("LoyShowdown", "[PetBuildRepository.getAll] 返回数量: count=${builds.size}")
            builds
        } catch (e: Exception) {
            Log.w("LoyShowdown", "[PetBuildRepository.getAll] Rust 异常，触发回退: ${e.message}")
            // Rust 异常时回退读 SharedPreferences
            fallbackLoad()
        }
    }

    /** 根据 ID 获取配置（账号可见性过滤）。 */
    suspend fun getById(id: String): PetBuild? = withContext(Dispatchers.IO) {
        initialize()
        Log.i("LoyShowdown", "[PetBuildRepository.getById] 查询 ID: $id")
        try {
            val build = loadPetBuild(id)?.toPetBuild()
                ?.takeIf { it.isVisibleFor(authRepository.currentAccountId()) }
            Log.i("LoyShowdown", "[PetBuildRepository.getById] 查询结果: ${if (build != null) "找到" else "未找到"}")
            build
        } catch (e: Exception) {
            Log.w("LoyShowdown", "[PetBuildRepository.getById] Rust 异常，触发回退: ${e.message}")
            fallbackLoad().find { it.id == id }
        }
    }

    /**
     * 保存配置（新建或更新，本地编辑路径：强制标脏待上传 + 写入当前账号）。
     *
     * ADR-186 v1.1：**统一在仓储盖 updatedAt 当前时刻**（单点，L1-016）——跨端合并靠它
     * 判「本地是否比云端新」；调用方传什么时间都不算数。
     */
    suspend fun save(build: PetBuild) = withContext(Dispatchers.IO) {
        initialize()
        val stamped = build.copy(updatedAt = System.currentTimeMillis() / 1000)
        Log.i(
            "LoyShowdown",
            "[PetBuildRepository.save] 保存 build: id=${build.id}, petName=${build.petName}, " +
                "updatedAt=${stamped.updatedAt}",
        )
        savePetBuild(stamped.toFfi())
    }

    /** 保存配置且不标脏（云端恢复写入专用，is_dirty=0；对齐 TeamRepository.saveTeamSynced）。 */
    suspend fun saveSynced(build: PetBuild) = withContext(Dispatchers.IO) {
        initialize()
        Log.i("LoyShowdown", "[PetBuildRepository.saveSynced] 云端恢复写入 build: id=${build.id}, petName=${build.petName}")
        savePetBuildSynced(build.toFfi())
    }

    /** 获取待上传的脏配置（is_dirty=1，增量同步用）。 */
    suspend fun getDirtyBuilds(): List<PetBuild> = getAll().filter { it.isDirty }

    /** 删除配置（记删除墓碑，供增量上传 deletes；ADR-186 v1.1）。 */
    suspend fun delete(id: String) = withContext(Dispatchers.IO) {
        initialize()
        Log.i("LoyShowdown", "[PetBuildRepository.delete] 删除 build ID: $id")
        deletePetBuild(id)
    }

    /** 应用云端删除：本地删配置但**不记**删除上报（拉取合并跟随云端时用）。 */
    suspend fun deleteLocal(id: String) = withContext(Dispatchers.IO) {
        initialize()
        Log.i("LoyShowdown", "[PetBuildRepository.deleteLocal] 跟随云端删除 build ID: $id")
        uniffi.loy_showdown_ffi.deletePetBuildLocal(id)
    }

    /** 单条标脏（合并「本地更新胜」时用；本地保存本就强制标脏）。 */
    suspend fun markDirty(id: String) = withContext(Dispatchers.IO) {
        initialize()
        uniffi.loy_showdown_ffi.markPetBuildDirty(id)
    }

    /** 清除全部脏标记（增量上传成功后调用）。 */
    suspend fun clearAllDirty() = withContext(Dispatchers.IO) {
        initialize()
        uniffi.loy_showdown_ffi.clearAllPetBuildDirty()
    }

    /** 待上报的已删除配置 UID。 */
    suspend fun listDeletedUids(): List<String> = withContext(Dispatchers.IO) {
        initialize()
        uniffi.loy_showdown_ffi.listDeletedPetBuildUids()
    }

    /** 清空删除上报记录（上传成功后）。 */
    suspend fun clearDeletedUids() = withContext(Dispatchers.IO) {
        initialize()
        uniffi.loy_showdown_ffi.clearDeletedPetBuildUids()
    }

    /** 生成唯一 ID。 */
    fun generateId(): String {
        val timestamp = System.currentTimeMillis()
        val random = (100000..999999).random()
        return "pb_${timestamp}_$random"
    }

    // ── 账号可见性（对齐 TeamRepository.isVisibleFor：未登录可见全部离线数据） ──

    private fun PetBuild.isVisibleFor(currentAccountId: String?): Boolean =
        currentAccountId == null || accountId == null || accountId == currentAccountId

    // ── 转换函数 ──

    private fun PetBuild.toFfi() = FfiPetBuild(
        id = id,
        petFormUid = petFormId,
        petName = petName,
        formName = formName,
        primaryType = primaryType,
        secondaryType = secondaryType,
        nature = nature,
        bloodline = bloodline,
        skillIds = buildString {
            append("[")
            skillIds.joinToString(",").let { append(it) }
            append("]")
        },
        skillNames = buildString {
            append("[")
            skillNames.joinToString(",") { "\"$it\"" }.let { append(it) }
            append("]")
        },
        ivHp = ivHp.toLong(),
        ivAttack = ivAttack.toLong(),
        ivMagicAttack = ivMagicAttack.toLong(),
        ivDefense = ivDefense.toLong(),
        ivMagicDefense = ivMagicDefense.toLong(),
        ivSpeed = ivSpeed.toLong(),
        tags = buildString {
            append("[")
            tags.joinToString(",") { "\"$it\"" }.let { append(it) }
            append("]")
        },
        description = description,
        createdAt = createdAt,
        // ADR-186 v1.1：本地修改时间（秒）；save 由仓储盖当前时刻，saveSynced 原样透传。
        updatedAt = updatedAt,
        // isDirty 由 FFI 按入口函数强制（save→1 / saveSynced→0），此处值仅透传。
        isDirty = isDirty,
        // 账号隔离：保存统一写当前登录账号（未登录 null = 离线数据）。
        accountId = authRepository.currentAccountId(),
        ballType = ballType.orEmpty(),
        // ADR-035 D8 投稿契约（2026-08-31 P1-3）：分享字段透传，链接路由由分享功能单独立项。
        isShared = isShared,
        sharedBuildId = sharedBuildId,
        publishTitle = publishTitle,
        publishDescription = publishDescription,
    ).also {
        Log.d("LoyShowdown", "[PetBuildRepository.toFfi] 转换 PetBuild→FfiPetBuild: id=${this.id}, petName=${this.petName}")
    }

    private fun FfiPetBuild.toPetBuild() = PetBuild(
        id = id,
        petFormId = petFormUid,
        petName = petName,
        formName = formName,
        primaryType = primaryType,
        secondaryType = secondaryType,
        nature = nature,
        bloodline = bloodline,
        skillIds = parseJsonIntArray(skillIds),
        skillNames = parseJsonStringArray(skillNames),
        ivHp = normalizeIv(ivHp.toInt()),
        ivAttack = normalizeIv(ivAttack.toInt()),
        ivMagicAttack = normalizeIv(ivMagicAttack.toInt()),
        ivDefense = normalizeIv(ivDefense.toInt()),
        ivMagicDefense = normalizeIv(ivMagicDefense.toInt()),
        ivSpeed = normalizeIv(ivSpeed.toInt()),
        tags = parseJsonStringArray(tags),
        description = description,
        createdAt = createdAt,
        updatedAt = updatedAt,
        isDirty = isDirty,
        accountId = accountId,
        ballType = ballType.ifBlank { null },
        // ADR-035 D8 投稿契约（2026-08-31 P1-3）：读回分享字段，供配置广场发布状态展示。
        isShared = isShared,
        sharedBuildId = sharedBuildId,
        publishTitle = publishTitle,
        publishDescription = publishDescription,
    ).also {
        Log.d("LoyShowdown", "[PetBuildRepository.toPetBuild] 转换 FfiPetBuild→PetBuild: id=${this.id}, petName=${this.petName}")
    }

    // ── 咕噜球已并入主存储（FfiPetBuild.ballType，2026-08-25 移除 prefs 双写） ──

    /**
     * 旧版个体值数据兼容（2026-08-23 前：编辑页直存用户视角值 7/8/9/10/31 而非 ×6）。
     *
     * 加载时归一化为内部存储值（×6）：7→42、8→48、9→54、10→60；旧「31」档无来源
     * （Flutter 无 31）归为最高档 60（用户视角 10）。判别：新格式恒为 6 的倍数
     * （0/42/48/54/60），非 6 倍数且 >0 视为旧格式。
     */
    private fun normalizeIv(v: Int): Int = when {
        v <= 0 -> 0
        v % 6 == 0 -> v
        v >= 31 -> 60
        else -> v * 6
    }

    private fun parseJsonIntArray(json: String): List<Int> {
        if (json.length <= 2) return emptyList()
        val trimmed = json.trim('[', ']')
        if (trimmed.isBlank()) return emptyList()
        return trimmed.split(",").mapNotNull { it.trim().toIntOrNull() }
    }

    private fun parseJsonStringArray(json: String): List<String> {
        if (json.length <= 2) return emptyList()
        val trimmed = json.trim('[', ']')
        if (trimmed.isBlank()) return emptyList()
        return trimmed.split(",").map { it.trim().removeSurrounding("\"") }
    }

    // ── 回退：读旧 SharedPreferences ──

    private fun fallbackLoad(): List<PetBuild> {
        Log.w("LoyShowdown", "[PetBuildRepository.fallbackLoad] 触发回退加载")
        val prefs = application.getSharedPreferences("pet_builds", Context.MODE_PRIVATE)
        val json = prefs.getString("builds", null) ?: run {
            Log.d("LoyShowdown", "[PetBuildRepository.fallbackLoad] SharedPreferences 无数据，回退数量: count=0")
            return emptyList()
        }
        return try {
            val arr = org.json.JSONArray(json)
            val builds = (0 until arr.length()).map { i ->
                val obj = arr.getJSONObject(i)
                PetBuild(
                    id = obj.optString("id", ""),
                    petFormId = obj.optString("petFormId", ""),
                    petName = obj.optString("petName", ""),
                    formName = obj.optString("formName", ""),
                    primaryType = obj.optString("primaryType", "normal"),
                    secondaryType = if (obj.has("secondaryType") && !obj.isNull("secondaryType")) obj.getString("secondaryType") else null,
                    nature = obj.optString("nature", "无修正"),
                    bloodline = obj.optString("bloodline", ""),
                    ballType = obj.optString("ballType").ifBlank { null },
                    skillIds = jsonArrayToIntList(obj.optJSONArray("skillIds")),
                    skillNames = jsonArrayToList(obj.optJSONArray("skillNames")),
                    ivHp = normalizeIv(obj.optInt("ivHp", 0)),
                    ivAttack = normalizeIv(obj.optInt("ivAttack", 0)),
                    ivMagicAttack = normalizeIv(obj.optInt("ivMagicAttack", 0)),
                    ivDefense = normalizeIv(obj.optInt("ivDefense", 0)),
                    ivMagicDefense = normalizeIv(obj.optInt("ivMagicDefense", 0)),
                    ivSpeed = normalizeIv(obj.optInt("ivSpeed", 0)),
                    tags = jsonArrayToList(obj.optJSONArray("tags")),
                    description = obj.optString("description", ""),
                    createdAt = obj.optLong("createdAt", System.currentTimeMillis()),
                )
            }
            Log.d("LoyShowdown", "[PetBuildRepository.fallbackLoad] 回退数量: count=${builds.size}")
            builds
        } catch (e: Exception) {
            Log.e("LoyShowdown", "[PetBuildRepository.fallbackLoad] JSON 解析失败: ${e.message}")
            emptyList()
        }
    }

    private fun jsonArrayToList(arr: org.json.JSONArray?): List<String> {
        if (arr == null) return emptyList()
        return (0 until arr.length()).map { arr.optString(it, "") }
    }

    private fun jsonArrayToIntList(arr: org.json.JSONArray?): List<Int> {
        if (arr == null) return emptyList()
        return (0 until arr.length()).map { arr.optInt(it, 0) }
    }
}