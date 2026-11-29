package com.loyshowdown.core.data.repository

import android.app.Application
import android.content.Context
import android.util.Log
import com.google.gson.JsonObject
import com.google.gson.JsonParser
import com.loyshowdown.core.data.api.PetAliasApi
import com.loyshowdown.core.data.api.PetAliasEntry
import com.loyshowdown.core.data.api.PetAliasSnapshot
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.launch
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock
import javax.inject.Inject
import javax.inject.Singleton

/**
 * 精灵别名本地仓库（ADR-129）：把服务端 `pet_alias_v2` 的全局共识 + 本人指认
 * 变成**本地可同步消费**的索引，供统一搜索核心做「零命中别名兜底」与未命中态指认。
 *
 * 与 Web `data/petAliasStore.ts` **同名同义**（L1-012）：
 *
 * ```
 * GET /api/aliases  → {version, aliases[global], mine[personal]}
 *   → 本地索引（pokedexNo / 规范名 → 别名[]）+ SharedPreferences 持久化（离线可用）
 *   → 搜索：SearchCore.filterWithAlias(..., aliasFieldsOf = aliasesFor)
 *   → 指认：submit() 成功后**立即并入本地索引**（个人口径即时生效）
 *   → 他票达标后服务端广播 {type:'pet_alias'} → refresh(force = true)
 * ```
 *
 * # 关键口径（ADR-129 §2.5）
 * - **并集消费**：全局 `active` + 本人 personal 都进索引（冲突时两端都命中、如实呈现）；
 * - **`disputed` 全局行不参与匹配**（冲突冻结：谁也不许把俗称硬塞给全站），但登记进
 *   [isDisputed] 供 UI 提示「社区对该俗称有分歧」；
 * - `version` 指纹不变则跳过重建（幂等）；失败静默（保留现有缓存，别名是增强）；
 * - 未命中上报**每会话每查询词一次**，只上报查询词本体（无用户身份）。
 *
 * # 存储约定（复用既有轻量约定）
 * 持久化走 SharedPreferences 存 JSON 快照（`pet_alias_prefs` / key 与 Web
 * `localStorage` 同名 `loyshowdown_pet_alias_cache.v1`），**不新开 DataStore 文件**：
 * 快照是「整块覆盖写、无订阅需求」的派生缓存，与 [ShareBackgroundStore]（同为
 * SharedPreferences + 单 key 整块读写）同约定；偏好类逐键读写的 SettingsDataStore 不适用。
 *
 * # 进程内只读入口（为什么有静态方法）
 * `:core:ui` 的共享组件 `PetSelectSheet` 无 Hilt 依赖（纯 Compose 模块，无法注入本类），
 * 需要直读别名做搜索兜底；故索引状态收敛在本类 companion（**唯一写入方 = 本仓库**），
 * 静态只读入口 [aliasesFor] / [isDisputed] 即 Web 模块级状态的 Kotlin 形态
 * （对齐 `petAliasStore.ts` 的模块级 `index`）。写路径（refresh/submit）仍必须经
 * Hilt 注入的实例（网络 + 持久化 + 鉴权）。
 *
 * ✅ 符合 L1-013（网络经 API 接口层）、L1-016（兜底规则在搜索核心、缓存规则在此处，各一处实现）、
 *    L1-019（共识口径见 ADR-129 / DBT-DATA-030）、L2-017（非阻塞：suspend + IO 经 Retrofit）
 */
@Singleton
class PetAliasRepository @Inject constructor(
    private val application: Application,
    private val petAliasApi: PetAliasApi,
    private val authRepository: AuthRepository,
) {

    companion object {
        private const val TAG = "PetAliasRepository"

        /** 本地快照持久化 key（与 Web `localStorage` 同名同义，便于跨端排查）。 */
        const val STORAGE_KEY = "loyshowdown_pet_alias_cache.v1"

        /** SharedPreferences 文件名（应用私有）。 */
        private const val PREFS_NAME = "pet_alias_prefs"

        /** 需登录时本端自造的失败码（服务端返回 401，本端在“无 token”时提前短路，文案口径与 Web 一致）。 */
        const val ERROR_LOGIN_REQUIRED = "login_required"

        /** 网络异常 / 无法解析错误体时的失败码（对齐 Web `petAliases.ts` 的 `?? 'network'`）。 */
        const val ERROR_NETWORK = "network"

        /** 索引快照：`pokedexNo` / 规范名 → 别名数组；disputed 别名单列（不参与匹配）。 */
        private class AliasIndex(
            val byPokedexNo: Map<Long, List<String>>,
            val byName: Map<String, List<String>>,
            val disputed: Set<String>,
        )

        private val EMPTY_INDEX = AliasIndex(emptyMap(), emptyMap(), emptySet())

        /** 进程内只读索引（唯一写入方 = 本类实例的 [refresh] / [submit]）。 */
        @Volatile
        private var index: AliasIndex = EMPTY_INDEX

        /** 全局清单全局 active + 本人 personal 原始行（重建索引 / 持久化用）。 */
        @Volatile
        private var globalEntries: List<PetAliasEntry> = emptyList()

        @Volatile
        private var mineEntries: List<PetAliasEntry> = emptyList()

        /** 服务端 `version` 指纹（幂等刷新判据）。 */
        @Volatile
        private var version: String = ""

        /** 本地快照是否已恢复（一次性，懒恢复）。 */
        @Volatile
        private var restored: Boolean = false

        /**
         * 上次成功拉取使用的令牌（null = 匿名）。
         *
         * 为什么需要：服务端 `version` 指纹**只覆盖全局行**（`scope='global'`），
         * 个人口径变化（登录 / 换号 / 登出 / 他设备指认）不改变指纹；故令牌指纹变化时
         * 必须无视 version 重建，否则并集消费拿不到本人 personal 指认（ADR-129 §2.5.3）。
         */
        @Volatile
        private var lastToken: String? = null

        /** 索引变更计数（订阅方据此重算；对应 Web `subscribePetAliases` 的 StateFlow 形态）。 */
        private val _revision = MutableStateFlow(0)

        /**
         * 索引变更只读流（供**无 Hilt 依赖**的 `:core:ui` 共享组件订阅重算，
         * 如 `PetSelectSheet` 把别名轮次纳入记忆化键）；实例侧另有 [PetAliasRepository.revision]，
         * 两者同源（同一 `_revision`）。
         */
        val revisionFlow: StateFlow<Int> get() = _revision.asStateFlow()

        /** 已上报未命中的查询词（会话内去重，避免每次输入都打服务端）。 */
        private val reportedMisses = java.util.concurrent.ConcurrentHashMap.newKeySet<String>()

        /** 内存状态变更锁（只覆盖纯内存读改写，不含网络等待）。 */
        private val stateLock = Any()

        /** 规范名归一（与服务端 `normalize_pet_name` / Web `normName` 同口径子集：去空白与零宽）。 */
        private fun normName(name: String): String =
            name.replace(Regex("[\\u200b-\\u200f\\ufeff\\u00a0\\s\\u3000]"), "")

        /**
         * 某只精灵的别名列表（搜索兜底字段；无别名 → 空数组）。
         *
         * 按 `pokedexNo` 与规范名两条路径查（图鉴行两者都有）；**静态只读入口**，
         * 供无 Hilt 依赖的 `:core:ui` 共享组件（`PetSelectSheet`）与实例方法共用同一份索引。
         */
        fun aliasesFor(pokedexNo: Long?, petName: String?, name: String?): List<String> {
            val idx = index
            val out = ArrayList<String>(2)
            if (pokedexNo != null) idx.byPokedexNo[pokedexNo]?.let { out.addAll(it) }
            for (candidate in listOf(petName, name)) {
                if (candidate.isNullOrEmpty()) continue
                val list = idx.byName[normName(candidate)] ?: continue
                for (alias in list) if (!out.contains(alias)) out.add(alias)
            }
            return out
        }

        /** 该别名是否存在社区分歧（UI 提示用；**不参与匹配**）。 */
        fun isDisputed(alias: String): Boolean = index.disputed.contains(alias)

        /** 内存态重建（纯内存，调用方负责持 [stateLock]）。 */
        private fun rebuildLocked() {
            val byPokedexNo = HashMap<Long, MutableList<String>>()
            val byName = HashMap<String, MutableList<String>>()
            val disputed = HashSet<String>()

            fun push(entry: PetAliasEntry, applyToMatching: Boolean) {
                if (entry.alias.isEmpty()) return
                if (!applyToMatching) {
                    disputed.add(entry.alias)
                    return
                }
                if (entry.pokedexNo > 0) {
                    val list = byPokedexNo.getOrPut(entry.pokedexNo) { ArrayList(1) }
                    if (!list.contains(entry.alias)) list.add(entry.alias)
                }
                val key = normName(entry.petName)
                if (key.isNotEmpty()) {
                    val list = byName.getOrPut(key) { ArrayList(1) }
                    if (!list.contains(entry.alias)) list.add(entry.alias)
                }
            }

            for (entry in globalEntries) push(entry, entry.status != "disputed")
            for (entry in mineEntries) push(entry, true)
            index = AliasIndex(byPokedexNo, byName, disputed)
        }

        /** 通知订阅方重算（索引已换新后调用）。 */
        private fun notifyChanged() {
            _revision.value = _revision.value + 1
        }

        /** 测试用：重置进程内内存态（不影响 SharedPreferences 快照）。 */
        internal fun resetInMemoryForTests() {
            synchronized(stateLock) {
                index = EMPTY_INDEX
                globalEntries = emptyList()
                mineEntries = emptyList()
                version = ""
                lastToken = null
                restored = true
                reportedMisses.clear()
            }
        }

        /** 测试用：直接灌入条目（跳过网络，验证索引推导/并集/disputed 语义）。 */
        internal fun seedInMemoryForTests(
            global: List<PetAliasEntry> = emptyList(),
            mine: List<PetAliasEntry> = emptyList(),
            versionFingerprint: String = "test",
        ) {
            synchronized(stateLock) {
                restored = true
                globalEntries = global
                mineEntries = mine
                version = versionFingerprint
                rebuildLocked()
            }
            notifyChanged()
        }

        /** 测试用：读取当前索引指纹（校验幂等跳过/重建行为）。 */
        internal fun versionForTests(): String = version
    }

    private val prefs = application.getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE)

    /** 刷新单飞护栏（并发 refresh 串行化；`version` 未变仍会幂等跳过重建与持久化）。 */
    private val refreshMutex = Mutex()

    /** 会话变更观察作用域（@Singleton 常驻；只做版本守卫下的轻量重拉）。 */
    private val scope = CoroutineScope(SupervisorJob() + Dispatchers.IO)

    /** 索引变更计数（VM/Compose 订阅重算；对应 Web `subscribePetAliases` 的 StateFlow 形态）。 */
    val revision: StateFlow<Int> = _revision.asStateFlow()

    init {
        // 会话变化（登录 / 登出 / 换号 / 令牌刷新）→ 重拉一次别名清单：
        // 对齐 Web `BattlePatchChannel` 的 `loggedIn` effect（登录后重新 `loadPetAliases()`），
        // 保证本人 personal 指认进入并集索引。失败静默（[refresh] 内部处理）。
        scope.launch {
            authRepository.sessionFlow.collect { refresh() }
        }
    }

    /**
     * 拉取并重建索引（幂等：`version` 未变且登录态未变则跳过；失败静默保留现有索引）。
     *
     * @param force true = 无视 `version` 指纹强制重建（WS `pet_alias` 广播 / 指认晋升后调用）。
     */
    suspend fun refresh(force: Boolean = false) {
        restore()
        refreshMutex.withLock {
            try {
                // 登录时附 token → 服务端附本人 personal 指认（并集消费）；无效/缺失令牌服务端按匿名处理。
                val tokenValue = authRepository.getAccessTokenValue()?.takeIf { it.isNotEmpty() }
                val response = petAliasApi.listAliases(tokenValue?.let { "Bearer $it" })
                if (!response.isSuccessful) {
                    Log.w(TAG, "别名清单拉取失败: HTTP ${response.code()}")
                    return
                }
                val root = response.body() ?: return
                val snapshot = PetAliasSnapshot.fromJson(root)
                val authChanged = tokenValue != lastToken
                if (!force && !authChanged && snapshot.version == version && version.isNotEmpty()) {
                    Log.d(TAG, "别名清单未变化（version=${snapshot.version}），跳过重建")
                    return
                }
                synchronized(stateLock) {
                    version = snapshot.version
                    globalEntries = snapshot.aliases
                    mineEntries = snapshot.mine
                    lastToken = tokenValue
                    rebuildLocked()
                    persist()
                }
                notifyChanged()
                Log.i(
                    TAG,
                    "别名清单已更新: version=${snapshot.version} global=${snapshot.aliases.size} " +
                        "mine=${snapshot.mine.size}",
                )
            } catch (e: kotlinx.coroutines.CancellationException) {
                // 取消必须透传（否则会话订阅循环会把取消静默吞掉）
                throw e
            } catch (e: Exception) {
                // 网络失败 / 离线：保留现有索引（含本地快照），别名是增强不阻断搜索
                Log.w(TAG, "别名清单拉取异常（静默）: ${e.message}")
            }
        }
    }

    /**
     * 某只精灵的别名列表（实例入口，委托进程内只读索引；语义同 [aliasesFor] 静态方法）。
     */
    fun aliasesFor(pokedexNo: Long?, petName: String?, name: String?): List<String> =
        Companion.aliasesFor(pokedexNo, petName, name)

    /** 该别名是否存在社区分歧（UI 提示用；不参与匹配）。 */
    fun isDisputed(alias: String): Boolean = Companion.isDisputed(alias)

    /**
     * 提交一条指认（**需登录**，ADR-129 D1）。
     *
     * 成功后**立即并入本地索引**（个人口径即时生效，不等下一次拉取）；
     * 服务端已晋升/冻结时随后强制重拉拿全局最新。
     */
    suspend fun submit(alias: String, petName: String, formName: String?): AliasSubmitResult {
        restore()
        val token = authRepository.getAccessTokenValue()
        if (token.isNullOrEmpty()) {
            // 登录门槛在客户端提前短路（对齐 Web `if (!getAccessToken()) return {error:'login_required'}`）
            return AliasSubmitResult(ok = false, error = ERROR_LOGIN_REQUIRED)
        }
        return try {
            val body = JsonObject().apply {
                addProperty("alias", alias)
                addProperty("pet_name", petName)
                if (!formName.isNullOrEmpty()) addProperty("form_name", formName)
            }
            val response = petAliasApi.submitAlias(body, "Bearer $token")
            val root = response.body()
            if (!response.isSuccessful || root == null) {
                val code = parseErrorCode(response.errorBody()?.string()) ?: ERROR_NETWORK
                Log.w(TAG, "指认提交失败: HTTP ${response.code()} error=$code")
                return AliasSubmitResult(ok = false, error = code)
            }
            val entry = PetAliasEntry(
                alias = root.stringOr("alias").ifEmpty { alias },
                pokedexNo = root.longOr("pokedexNo"),
                petName = root.stringOr("petName").ifEmpty { petName },
                formId = root.longOr("formId"),
                status = "active",
                hitCount = 0,
                scope = "personal",
            )
            val promoted = root.boolOr("promoted")
            val disputed = root.boolOr("disputed")
            synchronized(stateLock) {
                // 同别名旧行替换（改口语义：一个别名在本地只留最新靶）
                mineEntries = mineEntries.filter { it.alias != entry.alias } + entry
                rebuildLocked()
                persist()
            }
            notifyChanged()
            Log.i(
                TAG,
                "指认已记录: ${entry.alias} → ${entry.petName} promoted=$promoted disputed=$disputed",
            )
            // 晋升/冻结会改变全局清单 → 强制重拉一次（拿服务端最新并集）
            if (promoted || disputed) refresh(force = true)
            AliasSubmitResult(
                ok = true,
                alias = entry.alias,
                petName = entry.petName,
                pokedexNo = entry.pokedexNo,
                formId = entry.formId,
                promoted = promoted,
                disputed = disputed,
            )
        } catch (e: Exception) {
            Log.w(TAG, "指认提交异常（静默转错误码）: ${e.message}")
            AliasSubmitResult(ok = false, error = ERROR_NETWORK)
        }
    }

    /** 上报未命中查询词（每会话每词一次；fire-and-forget，无用户身份，失败静默）。 */
    suspend fun reportMiss(query: String) {
        val key = normName(query)
        if (key.isEmpty() || !reportedMisses.add(key)) return
        try {
            petAliasApi.reportSearchMiss(JsonObject().apply { addProperty("query", query) })
        } catch (e: Exception) {
            Log.d(TAG, "未命中上报异常（静默，不影响搜索）: ${e.message}")
        }
    }

    // ── 持久化（SharedPreferences 单 key JSON 快照；失败不阻断搜索） ──

    /** 懒恢复本地快照（幂等；损坏 → 视为空，下一次拉取覆盖）。 */
    private fun restore() {
        if (restored) return
        synchronized(stateLock) {
            if (restored) return
            restored = true
            try {
                val raw = prefs.getString(STORAGE_KEY, null) ?: return
                val root = JsonParser.parseString(raw).asJsonObject
                val snapshot = PetAliasSnapshot.fromStoredJson(root)
                version = snapshot.version
                globalEntries = snapshot.aliases
                mineEntries = snapshot.mine
                rebuildLocked()
                Log.i(TAG, "本地别名快照已恢复: version=${snapshot.version} 条目=${snapshot.aliases.size + snapshot.mine.size}")
            } catch (e: Exception) {
                // 缓存损坏 → 视为空（下一次成功拉取覆盖）
                Log.w(TAG, "本地别名快照损坏（视为空）: ${e.message}")
            }
        }
    }

    /** 落盘快照（调用方负责持 [stateLock]；失败不阻断搜索）。 */
    private fun persist() {
        try {
            val json = PetAliasSnapshot(version, globalEntries, mineEntries).toJson()
            prefs.edit().putString(STORAGE_KEY, json.toString()).apply()
        } catch (e: Exception) {
            // 存储不可用（配额等）→ 仅内存生效，不阻断搜索
            Log.w(TAG, "别名快照持久化失败（仅内存生效）: ${e.message}")
        }
    }

    /** 解析服务端错误体 `{error: "..."}`；无 / 非 JSON → null（调用方回落 network）。 */
    private fun parseErrorCode(raw: String?): String? {
        if (raw.isNullOrEmpty()) return null
        return try {
            val obj = JsonParser.parseString(raw).takeIf { it.isJsonObject }?.asJsonObject ?: return null
            obj.get("error")?.takeIf { !it.isJsonNull }?.asString?.takeIf { it.isNotEmpty() }
        } catch (_: Exception) {
            null
        }
    }

    private fun JsonObject.stringOr(name: String): String =
        get(name)?.takeIf { !it.isJsonNull }?.asString.orEmpty()

    private fun JsonObject.longOr(name: String): Long =
        get(name)?.takeIf { !it.isJsonNull }?.asLong ?: 0L

    private fun JsonObject.boolOr(name: String): Boolean =
        get(name)?.takeIf { !it.isJsonNull }?.asBoolean ?: false
}

/**
 * 指认提交结果（供 UI 文案：晋升 / 冲突 / 失败原因；对齐 Web `AliasSubmitOutcome`）。
 *
 * `error` 取值：`login_required`（本端无 token 短路）/ `rate_limited` / `target_unknown` /
 * `moderation_blocked` / `alias_too_long` / `empty` / `store_failed` / `network`（网络或解析失败）。
 */
data class AliasSubmitResult(
    val ok: Boolean,
    val alias: String? = null,
    val petName: String? = null,
    val pokedexNo: Long = 0L,
    val formId: Long = 0L,
    val promoted: Boolean = false,
    val disputed: Boolean = false,
    val error: String? = null,
)
