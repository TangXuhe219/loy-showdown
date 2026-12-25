package com.loyshowdown.core.data.repository

import android.app.Application
import android.util.Log
import com.loyshowdown.core.data.constants.SkillNameFixes
import com.loyshowdown.core.data.model.DataPackageIdentity
import com.loyshowdown.core.data.model.FormSkillCoverage
import com.loyshowdown.core.data.model.PetForm
import com.loyshowdown.core.data.model.ResonanceMagic
import com.loyshowdown.core.data.model.ResonanceMagics
import com.loyshowdown.core.data.model.Skill
import com.loyshowdown.core.data.model.SkillEffect
import com.loyshowdown.core.data.model.SkillLearner
import com.loyshowdown.core.data.model.TraitEffect
import java.io.File
import javax.inject.Inject
import javax.inject.Singleton
import org.json.JSONObject
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock
import kotlinx.coroutines.withContext
import com.loyshowdown.core.data.model.TermGlossary
import com.loyshowdown.core.data.service.NameNormalizer
// ADR-264 D4：可选先验包装载（数据包携带 → 启动采用时安装一次；规则面仍由引擎锁定）。
import uniffi.loy_showdown_ffi.installPriorBundle
import uniffi.loy_showdown_ffi.PetFormRow
import uniffi.loy_showdown_ffi.SkillRow
import uniffi.loy_showdown_ffi.TermRow
import uniffi.loy_showdown_ffi.initDatabase
import uniffi.loy_showdown_ffi.queryAllPetForms
import uniffi.loy_showdown_ffi.queryAllSkills
import uniffi.loy_showdown_ffi.queryAllTerms
import uniffi.loy_showdown_ffi.queryPetFormById
import uniffi.loy_showdown_ffi.queryResonanceMagicByItemId
import uniffi.loy_showdown_ffi.trySkillName
import uniffi.loy_showdown_ffi.queryResonanceMagics
import uniffi.loy_showdown_ffi.querySkillEffects
import uniffi.loy_showdown_ffi.querySkillsForForm
import uniffi.loy_showdown_ffi.querySkillsForFormWithMethod
import uniffi.loy_showdown_ffi.queryTermByDescId
import uniffi.loy_showdown_ffi.queryTermByUid
import uniffi.loy_showdown_ffi.queryTraitByName
import uniffi.loy_showdown_ffi.queryTraitByUid
import uniffi.loy_showdown_ffi.queryTraitEffects
import uniffi.loy_showdown_ffi.queryTraitEffectsByName

/**
 * 精灵数据仓库。
 *
 * Phase 2 真实数据接入（2026-08-14）：
 * 数据经 Rust Core（UniFFI + rusqlite）查询打包进 assets 的种子库 seed.db，
 * 不再使用硬编码假数据。双保险策略（符合项目关键逻辑兜底约定）：
 *   1. 种子库 assets 缺失 / 文件可空 → 内置 mock 兜底
 *   2. FFI 查询抛异常（.so 缺失、库文件损坏等）→ 内置 mock 兜底
 *
 * ✅ 符合 L1-013（前端不直接触库，统一经 Rust Core 接口）
 * ✅ 符合 L2-015~018（Kotlin 编码：协程 IO、单一职责）
 */
@Singleton
class PetRepository @Inject constructor(
    private val application: Application,
) {

    companion object {
        private const val TAG = "PetRepository"

        /**
         * 服务端映射补丁幂等账本（app_meta 键，[com.loyshowdown.app.service.MappingPatchApplier]
         * 写入）。核心数据层持有常量：[ensureSeedDb] 覆盖种子库时需同步作废账本（ADR-063 D3），
         * key 定义必须与写入方同源，禁止两处复写字面量（L2-011）。
         */
        const val APPLIED_MAPPING_PATCHES_KEY = "applied_mapping_patches"

        /**
         * ADR-116 热更来源标记（app_meta 键，DataPackageUpdater 写入）：
         * 值 = 热更包的 data_build_id。与 data_build_id 一致且 seed_hotfix/seed_rust.db
         * 存在时，[ensureSeedDb] 采用热更库而非 APK 内置库。
         */
        const val HOTFIX_BUILD_KEY = "hotfix_data_build_id"

        /**
         * 当前进程**实际生效**的种子库 build_id（app_meta 键，本类在 [ensureSeedDb]
         * 两个采用分支写入）。
         *
         * 与 [HOTFIX_BUILD_KEY] 配合判定「已下载但待重启」：
         * hotfix_data_build_id 存在 且 != applied_data_build_id ⇒ 新数据已落盘、
         * 本次进程仍跑旧库 ⇒ UI 提示「立即重启生效」（B 方案）。
         *
         * 只由 ensureSeedDb 写（下载器不写），故它天然代表「本进程启动时采用的版本」。
         */
        const val APPLIED_BUILD_KEY = "applied_data_build_id"

        /** 归一化精灵名用：去除空白（半角/全角空格、制表符等），供名称匹配兜底使用。 */
        private val WHITESPACE_REGEX = Regex("[\\s\u3000\u00A0]+")

        /**
         * 生效数据包身份文件名（ADR-330）：与生效库同目录（`filesDir/seed_data/`），
         * 内容 = `{pack_version, build_id, source}`。**这是数据包版本的真相源**，
         * 不依赖 team_db（app_meta）初始化时序。
         */
        private const val ACTIVE_MANIFEST_NAME = "manifest.json"

        /** APK 内置数据包 manifest（随包分发；`pack_version` / `build_id` 为版本真相）。 */
        private const val BUNDLED_MANIFEST_ASSET = "seed_data/manifest.json"

        /** 热更数据包 manifest 文件名（DataPackageUpdater 下载成功时写入 `seed_hotfix/`）。 */
        private const val HOTFIX_MANIFEST_NAME = "manifest.json"
    }

    private val petCache = mutableListOf<PetForm>()
    private val skillCache = mutableListOf<Skill>()
    @Volatile
    private var initialized = false

    /**
     * 初始化互斥锁（双重检查锁）。
     *
     * 背景：TempLineupStore.restore()（@Singleton 构造时启动）与
     * PetListViewModel.loadPets() 会并发调用 initialize()，若仅靠
     * `initialized` 布尔标志，两个协程可能同时通过检查并各自执行
     * petCache.addAll(...)，导致缓存内精灵重复 → LazyVerticalGrid
     * 相同 key（formUid）撞车崩溃（Key already used）。
     */
    private val initMutex = Mutex()

    /**
     * 种子库在 assets 中的路径。
     * Rust schema 版（由 tools/migrate_v69_to_rust.py 生成），
     * build.gradle.kts 已将项目根 assets/seed_data 打入 assets 根。
     */
    private val seedDbAssetPath = "seed_data/seed_rust.db"

    /**
     * 热更数据包目录（ADR-116）：`DataPackageUpdater` 的落盘位置（整包语义：
     * 全部文件校验通过后才换名进本目录）。是否采用由 manifest 版本判定，见 [ensureSeedDb]。
     */
    private val hotfixDir = File(application.filesDir, "seed_hotfix")

    /**
     * 初始化仓库：确保种子库拷贝到 filesDir → Rust Core init →
     * FFI 查询真实数据填充缓存。任一环节失败回退 mock，保证 App 可用。
     */
    suspend fun initialize() {
        if (initialized) {
            Log.i("LoyShowdown", "[PetRepository.initialize] 已初始化，跳过")
            return
        }
        initMutex.withLock {
            // 双重检查锁：等待锁期间可能已被其他协程完成初始化
            if (initialized) {
                Log.i("LoyShowdown", "[PetRepository.initialize] 已初始化，跳过（锁内复查）")
                return
            }
            Log.i(
                "LoyShowdown",
                "[PetRepository.initialize] 开始初始化（调用线程=${Thread.currentThread().name}）",
            )
            withContext(Dispatchers.IO) {
                val tStartNs = System.nanoTime()
                try {
                    val tSeedNs = System.nanoTime()
                    val dbFile = ensureSeedDb()
                    val seedMs = (System.nanoTime() - tSeedNs) / 1_000_000
                    // [ADR-378 D1] 首启 ANR 登记项的机械判据：把实际执行线程与各段耗时落日志。
                    // 正常形态 = `thread=DefaultDispatcher-worker-*`；若出现 `thread=main`
                    // 即为「种子库拷贝跑回主线程」的回归。
                    Log.i(
                        TAG,
                        "[startup-probe] ensureSeedDb thread=${Thread.currentThread().name} " +
                            "耗时=${seedMs}ms size=${dbFile.length()}",
                    )
                    Log.d("LoyShowdown", "[PetRepository.initialize] 种子库路径: ${dbFile.absolutePath}")
                    val tInitNs = System.nanoTime()
                    initDatabase(dbFile.absolutePath)
                    val initMs = (System.nanoTime() - tInitNs) / 1_000_000
                    // ADR-270：库已就绪后做一次技能名抽样自检（必须在 initDatabase 之后）。
                    logSeedIdentityCheck(dbFile.length())
                    val tQueryNs = System.nanoTime()
                    val petForms = queryAllPetForms().map { it.toPetForm() }
                    // 2026-12-25：技能缓存按协议 id 归一 + 去重（同 Web skillCatalog 口径）；
                    // 学习面/队伍已用协议 id，缓存仍留 7999xxx 会导致 picker/详情按协议 id 查不到。
                    val skills = canonicalizeSkillList(queryAllSkills().map { it.toSkill() })
                    val queryMs = (System.nanoTime() - tQueryNs) / 1_000_000
                    Log.i(
                        TAG,
                        "[startup-probe] initDatabase=${initMs}ms query=${queryMs}ms " +
                            "total=${(System.nanoTime() - tStartNs) / 1_000_000}ms",
                    )
                    petCache.addAll(petForms)
                    skillCache.addAll(skills)
                    Log.i("LoyShowdown", "[PetRepository.initialize] 初始化完成: petForms=${petForms.size}, skills=${skills.size}")
                    // ADR-330：种子库就绪后再镜像一次数据包身份到 app_meta——
                    // ensureSeedDb 执行时 team_db 可能尚未初始化（镜像会静默失败），
                    // 此处补写且幂等；失败只记日志，不影响种子库可用性。
                    mirrorIdentityToAppMeta(readActiveIdentity())
                } catch (e: Exception) {
                    Log.e("LoyShowdown", "[PetRepository.initialize] 初始化异常，回退 mock: $e")
                    // 双保险：Rust Core 不可用时回退内置 mock，不阻塞 UI 启动
                    loadMockData()
                }
                initialized = true
            }
        }
    }

    /**
     * 确保 seed_rust.db 位于 filesDir 下，并落盘「当前生效数据包身份」。
     *
     * 背景：Android assets 是压缩资源、无真实文件路径，SQLite 必须用
     * 真实文件路径打开，故首次启动拷贝到 filesDir/seed_data/。
     *
     * ## 生效判据（2026-11-10 重写 · ADR-330）
     *
     * 生效数据包 = [DataPackageIdentity.select]：内置 vs 热更，**热更仅在严格更新时生效**
     * （内置随 APK 发版，APK 升级带回更新包时自动压过热更包；同版或更低的热更包一律不采用）。
     * 身份取自两份 manifest 的 `pack_version` / `build_id`：
     * - 内置 `assets/seed_data/manifest.json`（随包分发）
     * - 热更 `filesDir/seed_hotfix/manifest.json`（DataPackageUpdater 下载成功时写入）
     *
     * ## 为什么不读 app_meta（旧实现的结构性缺陷，实机取证）
     *
     * 旧实现用 `getAppMeta("data_build_id")` 判刷新，但 app_meta 在 team_db 里，而本方法
     * 早于 `initTeamDb` 运行 ⇒ 读取必抛「Team database not initialized」⇒ 恒按缺失处理：
     * ① 每次启动重拷 3MB 种子库；② 每次清空映射补丁账本（服务端补丁被迫重放）；
     * ③ ADR-116 热更判据 `hotfix_data_build_id == data_build_id` 恒假 ⇒ **热更包永不生效**。
     * 现在身份写在库旁边的 `seed_data/manifest.json`，与 team_db 初始化时序无关。
     *
     * app_meta 三键仍写，但降级为**镜像**（只供 /check-update 上报与旧路径只读），
     * 不再是任何判据的真相源。
     */
    private suspend fun ensureSeedDb(): File {
        val dir = File(application.filesDir, "seed_data").apply { mkdirs() }
        val target = File(dir, "seed_rust.db")
        val activeManifest = File(dir, ACTIVE_MANIFEST_NAME)
        // WAL 残留防护（2026-08-31 根因修复）：Rust Core 以 WAL 模式打开种子库，
        // 旧版本运行会留下 seed_rust.db-wal/-shm。主库被覆盖替换后，残留的旧 WAL
        // 会被 SQLite 恢复并污染新库（实测：覆盖后 queryAllPetForms 返回 0 条）。
        // 故每次比对/拷贝主库前先清掉 WAL 残留，保证新库以干净状态打开。
        File(dir, "seed_rust.db-wal").delete()
        File(dir, "seed_rust.db-shm").delete()

        val bundled = readIdentityOrUnknown(
            opener = { application.assets.open(BUNDLED_MANIFEST_ASSET) },
            source = DataPackageIdentity.Source.BUNDLED,
            label = "assets:$BUNDLED_MANIFEST_ASSET",
        )
        val hotfixDb = File(hotfixDir, "seed_rust.db")
        val hotfix = readIdentityOrUnknown(
            opener = { File(hotfixDir, HOTFIX_MANIFEST_NAME).inputStream() },
            source = DataPackageIdentity.Source.HOTFIX,
            label = "hotfix:$HOTFIX_MANIFEST_NAME",
        )
        // 整包完整性（ADR-116 整包语义）：manifest 在但库缺失/为空 = 半套数据（下载中断），
        // 回退内置，绝不采用半套。
        val selected = DataPackageIdentity.select(bundled, hotfix)
        val chosen =
            if (selected.source == DataPackageIdentity.Source.HOTFIX &&
                (!hotfixDb.exists() || hotfixDb.length() <= 0)
            ) {
                Log.w(TAG, "[ensureSeedDb] 热更 manifest 存在但 seed_rust.db 缺失/为空 ⇒ 回退内置包")
                bundled
            } else {
                selected
            }
        val active = readActiveIdentity()

        // 防降级清理：内置不劣于热更 ⇒ 热更目录作废（否则两份同版/旧版并存，反复被判「待生效」）。
        if (chosen.source == DataPackageIdentity.Source.BUNDLED && hotfix.isKnown && hotfixDir.exists()) {
            hotfixDir.deleteRecursively()
            Log.i(
                TAG,
                "[ensureSeedDb] 热更包 ${hotfix.packVersion}/${hotfix.buildId} 不新于内置 " +
                    "${bundled.packVersion}/${bundled.buildId} ⇒ 热更目录已清除",
            )
        }

        val alreadyActive =
            target.exists() && target.length() > 0 && chosen.isKnown && chosen.sameAs(active)
        when {
            alreadyActive -> Log.d(
                TAG,
                "[ensureSeedDb] 数据包身份未变（${chosen.packVersion}/${chosen.buildId}），复用本地库",
            )

            chosen.source == DataPackageIdentity.Source.HOTFIX -> {
                hotfixDb.inputStream().use { input ->
                    target.outputStream().use { output -> input.copyTo(output) }
                }
                Log.i(TAG, "[ensureSeedDb] 采用热更数据包 ${chosen.packVersion}/${chosen.buildId}")
            }

            else -> {
                application.assets.open(seedDbAssetPath).use { input ->
                    target.outputStream().use { output -> input.copyTo(output) }
                }
                // 覆盖语义（ADR-063 D3）：库内映射修复随库丢失 ⇒ 作废幂等账本，服务端补丁可重放。
                // 现在只在**真的换库**时清；旧实现每次启动都清（因为身份判据恒失效）。
                runCatching { setAppMeta(APPLIED_MAPPING_PATCHES_KEY, "{\"versions\":[]}") }
                    .onFailure { Log.w(TAG, "[ensureSeedDb] 覆盖后清账失败（不影响初始化）: $it") }
                Log.i(
                    TAG,
                    "[ensureSeedDb] 采用内置数据包 ${chosen.packVersion}/${chosen.buildId}" +
                        "（size=${target.length()}，前一次身份=${active.packVersion}/${active.buildId}）",
                )
            }
        }
        if (!alreadyActive) writeActiveIdentity(activeManifest, chosen)
        mirrorIdentityToAppMeta(chosen)

        // ADR-264 D4 先验包：与生效库同源（热更带 prior.json 则装热更的），FFI 安装幂等。
        if (chosen.source == DataPackageIdentity.Source.HOTFIX) {
            installPriorIfPresent(File(hotfixDir, "prior.json"))
        } else {
            installPriorFromAssetsIfPresent()
        }
        return target
    }

    /** 读 manifest 为身份；不可读（缺失/损坏）返回 [DataPackageIdentity.UNKNOWN] 并记日志。 */
    private fun readIdentityOrUnknown(
        opener: () -> java.io.InputStream,
        source: DataPackageIdentity.Source,
        label: String,
    ): DataPackageIdentity = runCatching {
        opener().use { readIdentity(it, source) }
    }.getOrElse {
        Log.d(TAG, "[ensureSeedDb] 数据包 manifest 不可读（$label）：${it.message}")
        DataPackageIdentity.UNKNOWN
    }

    private fun readIdentity(
        input: java.io.InputStream,
        source: DataPackageIdentity.Source,
    ): DataPackageIdentity {
        val json = JSONObject(input.bufferedReader().use { it.readText() })
        return DataPackageIdentity(
            packVersion = json.optString("pack_version").ifBlank { json.optString("version") },
            buildId = json.optString("build_id"),
            source = source,
        )
    }

    /** 当前生效数据包身份（`filesDir/seed_data/manifest.json`，由 [ensureSeedDb] 写出）。 */
    private fun readActiveIdentity(): DataPackageIdentity = readIdentityOrUnknown(
        opener = { File(application.filesDir, "seed_data/$ACTIVE_MANIFEST_NAME").inputStream() },
        source = DataPackageIdentity.Source.BUNDLED,
        label = "active:$ACTIVE_MANIFEST_NAME",
    )

    private fun writeActiveIdentity(file: File, identity: DataPackageIdentity) {
        runCatching {
            file.parentFile?.mkdirs()
            file.writeText(
                JSONObject()
                    .put("pack_version", identity.packVersion)
                    .put("build_id", identity.buildId)
                    .put("source", identity.source.name.lowercase())
                    .toString(),
            )
        }.onFailure { Log.w(TAG, "[ensureSeedDb] 写入生效身份失败（不影响初始化）: $it") }
    }

    /**
     * app_meta 镜像（best-effort）。
     *
     * 真相源已改为 manifest 文件；这里只把同一份身份镜像进 team_db 供旧读路径与
     * 服务端上报消费。team_db 尚未初始化时整段失败并只记日志（不影响种子库就绪）。
     *
     * **覆盖写**（不再「仅缺失时写」）：旧实现在这里写了一次 `"1.0.0"` 占位常量后
     * 永不更新，成为 `/check-update` 假警报的持久污染源。
     */
    private suspend fun mirrorIdentityToAppMeta(identity: DataPackageIdentity) {
        runCatching {
            if (getAppMeta("seed_initialized").isNullOrEmpty()) {
                setAppMeta("seed_initialized", "1")
            }
            setAppMeta("active_pack_version", identity.packVersion)
            // data_version 与 pack_version 同源：旧的独立 "1.0.0" 是占位常量（ADR-330 口径变更）
            setAppMeta("data_version", identity.packVersion)
            setAppMeta("data_build_id", identity.buildId)
            setAppMeta(
                HOTFIX_BUILD_KEY,
                if (identity.source == DataPackageIdentity.Source.HOTFIX) identity.buildId else "",
            )
            setAppMeta(APPLIED_BUILD_KEY, identity.buildId)
        }.onFailure { e -> Log.w(TAG, "[ensureSeedDb] app_meta 镜像写入失败（不影响初始化）: $e") }
    }

    /**
     * 种子库身份自检（ADR-270 · 技能名映射取证）。
     *
     * 背景（实机 2026-11-04）：协议行出现 `skill_id=7070290 → 过山车`，而仓库
     * `seed_rust.db` 同 id = 相位移动；同一 id 两个名字会污染技能面/军师/跨局修正。
     * 该日志把「设备上实际生效的库」摊开：build id、文件大小、5 个抽样 id 的解析名。
     * - 抽样命中与仓库一致 ⇒ 映射代码/修正表问题；
     * - 抽样与协议行一致（过山车）⇒ 设备库陈旧（版本键相同 + 大小相同导致未覆盖）。
     *
     * 只读、仅一次（随 ensureSeedDb），不阻塞主线程（调用方在 IO）。
     */
    private suspend fun logSeedIdentityCheck(dbSize: Long) {
        withContext(Dispatchers.IO) {
            runCatching {
                // 抽样：协议实际出现过的 5 个 id（含一个图鉴未收录项，用于观察兜底占位）
                val samples = listOf(7070290u, 7100170u, 7050260u, 7020660u, 7050240u)
                val bound = samples.joinToString(", ") { id ->
                    "$id=${trySkillName(id) ?: "∅"}"
                }
                // 身份取自生效 manifest（ADR-330）：此前打的是硬编码常量 "1.0.0"，
                // 取证明「设备上到底跑哪版数据包」时等于没有信息。
                val identity = readActiveIdentity()
                Log.i(
                    TAG,
                    "[seed-check] pack=${identity.packVersion} build=${identity.buildId} " +
                        "source=${identity.source} size=$dbSize samples: $bound",
                )
            }.onFailure { Log.w(TAG, "[seed-check] 自检失败（不影响初始化）: ${it.message}") }
        }
    }

    /**
     * ADR-264 D4：装载可选先验包（`prior_bundle/v1`，随数据包/内置 assets 分发）。
     *
     * 语义边界：
     * - 只影响引擎**初始信念 prior**（敌方性格/个体/技能面先验分布），**不改结算规则**——
     *   规则面仍编译在 Rust、由 engine_rule_hash 锁定（L1-018）；
     * - 缺失合法（旧包/未产出）；解析/校验失败只记日志，旧先验或内嵌 wiki 快照继续服务；
     * - `installPriorBundle` 为阻塞 FFI，统一放 IO 线程（L2-017）。
     */
    private suspend fun installPriorIfPresent(file: File) {
        if (!file.exists() || file.length() <= 0L) return
        val json = runCatching { file.readText() }.getOrNull() ?: return
        installPriorJson(json, file.absolutePath)
    }

    /** 内置 assets 版（`seed_data/prior.json`；不存在则静默跳过）。 */
    private suspend fun installPriorFromAssetsIfPresent() {
        val json = runCatching {
            application.assets.open("seed_data/prior.json").bufferedReader().use { it.readText() }
        }.getOrNull() ?: return
        installPriorJson(json, "assets:seed_data/prior.json")
    }

    private suspend fun installPriorJson(json: String, source: String) {
        if (json.isBlank()) return
        withContext(Dispatchers.IO) {
            try {
                val generation = installPriorBundle(json)
                Log.i(TAG, "[prior] 先验包装载成功 generation=$generation source=$source")
            } catch (e: Exception) {
                Log.w(TAG, "[prior] 先验包装载失败（保持旧先验）: $e")
            }
        }
    }

    /**
     * 返回「已下载但本次进程未生效」的热更数据 build_id；无待生效数据时返回 null。
     *
     * 判定（ADR-330，改为纯文件判据、不读 app_meta）：
     * 热更 manifest 存在且**严格新于**当前生效包（[DataPackageIdentity.select] 会选它）
     * 时 = 待生效；否则 null。UI 据此显示「新数据已就绪，立即重启生效」横幅。
     *
     * 读取异常按「无待生效」处理，不打扰用户（与热更链路静默容错口径一致）。
     */
    suspend fun pendingHotfixBuildId(): String? = withContext(Dispatchers.IO) {
        runCatching {
            val hotfix = readIdentityOrUnknown(
                opener = { File(hotfixDir, HOTFIX_MANIFEST_NAME).inputStream() },
                source = DataPackageIdentity.Source.HOTFIX,
                label = "hotfix:$HOTFIX_MANIFEST_NAME",
            )
            if (!hotfix.isKnown) {
                null
            } else {
                val active = readActiveIdentity()
                val pending = DataPackageIdentity.select(active, hotfix)
                if (pending.source == DataPackageIdentity.Source.HOTFIX) hotfix.buildId else null
            }
        }.getOrNull()
    }

    /**
     * 读取客户端数据版本三元组（供 /check-update 上报与对局样本溯源）。
     *
     * **真相源 = 生效数据包身份文件**（`filesDir/seed_data/manifest.json`，[ensureSeedDb] 写出），
     * 与 team_db 初始化时序无关；文件缺失时才退回 app_meta 镜像。
     *
     * 2026-11-10 口径变更（ADR-330）：此前恒返回 `ServerConfig` 里的硬编码 `"1.0.0"`，
     * 导致 `/check-update` 每次都判「数据包有新版本」+ 对局样本把 data_version 记成占位值。
     * 现在返回真实 `pack_version` / `build_id`；**读不到时返回空串（未知）而不是假版本**
     * （调用方均按「空 = 未知」处理：决策快照空值拒绝记录，服务端空值不参与比较）。
     *
     * @return Triple(dataVersion, dataBuildId, packVersion)；dataVersion 与 packVersion 同源
     */
    suspend fun getDataVersionInfo(): Triple<String, String, String> = withContext(Dispatchers.IO) {
        val active = readActiveIdentity()
        if (active.isKnown) {
            val pack = active.packVersion.ifBlank { active.buildId }
            Triple(pack, active.buildId, pack)
        } else {
            runCatching {
                val build = getAppMeta("data_build_id").orEmpty()
                val pack = getAppMeta("active_pack_version").orEmpty()
                Triple(
                    getAppMeta("data_version").orEmpty().ifBlank { pack },
                    build,
                    pack,
                )
            }.getOrElse {
                Log.w(TAG, "[getDataVersionInfo] 身份文件与 app_meta 均不可读，按未知上报: ${it.message}")
                Triple("", "", "")
            }
        }
    }

    /** FFI 行 → 应用模型（id 为 form_uid 字符串；扩展字段 description/进化链/身高体重）。
     *  2026-08-24 补：formType / packetFormId / gamePetId（数据契约缺口）。 */
    private fun PetFormRow.toPetForm() = PetForm(
        id = id,
        pokedexNo = pokedexNo.toInt(),
        petName = petName,
        formName = formName,
        primaryType = primaryType,
        secondaryType = secondaryType?.takeIf { it.isNotBlank() },
        hp = hp,
        attack = attack,
        magicAttack = magicAttack,
        defense = defense,
        magicDefense = magicDefense,
        speed = speed,
        traitName = traitName,
        // ADR-262（2026-11-03）：特性身份键（指向 traits.trait_uid）。同名不同效果的特性
        // （「游戏的本质」1~6 / 1~20）靠它区分；取特性描述应优先按 uid。
        traitUid = traitUid.takeIf { it.isNotBlank() },
        leaderTraitName = leaderTraitName,
        description = description,
        evolvesFromUid = evolvesFromUid,
        familyId = familyId,
        evolutionStage = evolutionStage,
        heightMin = heightMin,
        heightMax = heightMax,
        weightMin = weightMin,
        weightMax = weightMax,
        // 2026-08-24（数据契约缺口修复）：is_leader_form 列源库全表 594 行恒为 0（未填），
        // form_type 才是权威字段（default/variant/leader，61 条 leader）。统一由 formType 推导，
        // 否则"霜翼领主/鸭吉吉国王"等首领形态会被误判为普通形态（对齐 Flutter 以 formType 过滤）。
        isLeaderForm = formType == "leader",
        formType = formType,
        packetFormId = packetFormId?.toInt(),
        gamePetId = gamePetId?.toInt(),
        // i18n 英文列（ADR-010，为空则回退中文）
        petNameEn = petNameEn,
        formNameEn = formNameEn,
        traitNameEn = traitNameEn,
        leaderTraitNameEn = leaderTraitNameEn,
        descriptionEn = descriptionEn,
        // 资源列（2026-08-28 资源透传契约补齐）：直接透传 FFI 原始值，归一化交消费端
        spriteUrl = spriteUrl,
        iconUrl = iconUrl,
        // ADR-035（2026-08-31）图鉴扩展字段（seed_rust.db pet_forms 列，旧 seed.db 实拷）
        distribution = distribution,
        starValue = starValue,
        reviewPrice = reviewPrice,
        statTotal = statTotal,
        genderRatio = genderRatio,
        eggGroup = eggGroup,
        talentList = talentList,
        topicList = topicList,
        isPrimaryForm = isPrimaryForm,
        // 2026-09-01 进化条件（由 pet_evolution_chain 的 is_current 行派生，migrate_v69_to_rust.py 落 seed_rust.db pet_forms 列）
        evolveLevel = evolveLevel,
        evolveCondition = evolveCondition,
    )

    /** FFI 行 → 应用模型（max_hits=0 视为无多段，transmission/防御/应对字段直读）。
     *  2026-08-24 补：skillUid / powerType / powerDescription（数据契约缺口）。 */
    /**
     * 技能对象按协议 id 归一（2026-12-25 · DBT-DATA-086 B2 客户端归一补完）。
     * 名称修正与 id 收缩都在这一处做，避免各查询入口口径分叉（L1-016）。
     */
    private fun canonicalizeSkill(raw: Skill): Skill {
        val cid = SkillNameFixes.canonicalGameId(raw.id)
        if (cid <= 0) return raw
        return raw.copy(id = cid, name = SkillNameFixes.canonical(cid, raw.name))
    }

    /**
     * 技能列表按协议 id 归一 + 去重。
     * 同一规范 id 优先保留「本身已是协议 id」的行（协议真值）；仅旧行存在时以旧行内容补出。
     * 学习面查询可能同时返回新旧两行（如 700xxx + 7999xxx 同技能），去重后 picker/战斗装配不再重复。
     */
    private fun canonicalizeSkillList(raw: List<Skill>): List<Skill> {
        // value = (规范技能, 来源行是否已是协议 id)
        val chosen = LinkedHashMap<Int, Pair<Skill, Boolean>>()
        for (s in raw) {
            val cid = SkillNameFixes.canonicalGameId(s.id)
            if (cid <= 0) continue
            val isProtocolRow = s.id == cid
            val existing = chosen[cid]
            if (existing == null || (isProtocolRow && !existing.second)) {
                chosen[cid] = canonicalizeSkill(s) to isProtocolRow
            }
        }
        return chosen.values.map { it.first }
    }

    private fun SkillRow.toSkill() = Skill(
        id = id.toInt(),
        // 2026-11-20：图鉴/旧 data pack 的已知 id 错名（7130330→振翅 等）在映射单点修正。
        name = SkillNameFixes.canonical(id.toInt(), name),
        power = power,
        type = type,
        category = category,
        priority = priority,
        cost = cost,
        maxHits = maxHits.toInt().takeIf { it > 0 },
        transmission = transmission,
        description = description,
        counterType = counterType,
        defenseDamageReduction = defenseDamageReduction,
        counterDamageMultiplier = counterDamageMultiplier,
        counterPowerBonus = counterPowerBonus,
        counterHitMultiplier = counterHitMultiplier,
        counterHitOverride = counterHitOverride,
        skillUid = skillUid,
        powerType = powerType,
        powerDescription = powerDescription,
        // i18n 英文列（ADR-010，为空则回退中文）
        nameEn = nameEn,
        descriptionEn = descriptionEn,
        // D1（2026-08-31）：技能判定字段（Rust FFI SkillRow 补暴露）
        hasAdditionalEffects = hasAdditionalEffects,
        hasBurst = hasBurst,
        isCombo = isCombo,
        isInterrupt = isInterrupt,
        isChargeSkill = isChargeSkill,
        // 2026-09-21：迅捷技能（skills.is_swift；主动换人入场时引擎自动释放）
        isSwift = isSwift,
        // 2026-09-21：巧变范围（skills.qiao_bian_scope，JSON 字符串原样透传）
        qiaoBianScope = qiaoBianScope,
        // 2026-09-25：技能自带冷却（skills.self_cooldown，面板回合数；0 = 无）
        selfCooldown = selfCooldown,
        // ADR-035（2026-08-31）：技能判定字段 + 效果条目（seed_rust.db skills 列，旧 seed.db 实拷）
        usage = usage,
        costTurnReduction = costTurnReduction,
        isRealSkill = isRealSkill,
        isEffectContainer = isEffectContainer,
        iconPath = iconPath,
        notes = notes,
        // 多效果容器拆分条目：按 skillUid 关联 skill_effects 表（FFI 同步查询，旧库 18 条；
        // skillUid 为 null 时无效果，走空列表兜底，对齐 Flutter Skill.effects 内嵌列表）。
        effects = skillUid?.let { uid ->
            uniffi.loy_showdown_ffi.querySkillEffects(uid).map { SkillEffect.fromSkillEffectRow(it) }
        } ?: emptyList(),
    )

    /**
     * 获取所有精灵形态列表。
     */
    suspend fun getAllPets(): List<PetForm> {
        if (!initialized) {
            Log.e("LoyShowdown", "[PetRepository.getAllPets] 仓库未初始化")
            throw IllegalStateException("Repository not initialized")
        }
        Log.d("LoyShowdown", "[PetRepository.getAllPets] 查询结果: count=${petCache.size}")
        return petCache
    }

    /**
     * 根据 form_uid 获取单个精灵形态。
     */
    suspend fun getPetById(id: String): PetForm? {
        val result = petCache.find { it.id == id }
        Log.d("LoyShowdown", "[PetRepository.getPetById] id=$id, found=${result != null}")
        return result
    }

    /**
     * 查询同宠物名的全部可配置形态（排除首领形态），形态选择用。
     *
     * 2026-08-24（数据层对齐）：对齐 Flutter `Pet.forms` 语义——同一精灵（petName 相同）
     * 的 default/variant 形态集合（如雪绒鸟的春夏秋冬、鸭吉吉的多个样子），
     * 首领形态（formType == "leader"）不在阵容配置阶段可选（以 formType 为权威，
     * 源库 is_leader_form 列未填；对齐 Flutter `formType.isNotValue('leader')`）。
     *
     * 注意：Flutter 中"圣光迪莫/圣草迪莫"等虽共享 pokedex_no=1，但 petName 不同，
     * 属于独立精灵（独立 Pet），不在此列表内。
     */
    suspend fun formsByName(petName: String): List<PetForm> {
        val result = petCache.filter { it.petName == petName && it.formType != "leader" }
        Log.d("LoyShowdown", "[PetRepository.formsByName] petName=$petName, count=${result.size}")
        return result
    }

    /**
     * 查询某精灵形态的全部技能（Rust Core 联查 pet_form_skills）。
     */
    suspend fun skillsForForm(formUid: String): List<Skill> = withContext(Dispatchers.IO) {
        Log.d("LoyShowdown", "[PetRepository.skillsForForm] 开始查询: formUid=$formUid")
        // 2026-12-25：与 skillsForFormWithMethod 同口径按协议 id 归一 + 去重——
        // 战斗装配按槽位技能 id（协议 id）从本表筛选，未归一会被滤掉导致配招丢失。
        val result = canonicalizeSkillList(querySkillsForForm(formUid).map { it.toSkill() })
        Log.d("LoyShowdown", "[PetRepository.skillsForForm] 查询完成: count=${result.size}")
        result
    }

    /**
     * 查询某精灵形态的全部技能（含学习方式，技能池分组用）。
     *
     * 数据源 Rust FFI `querySkillsForFormWithMethod`（pet_form_skills.learn_method/learn_level），
     * 供技能 Tab「全部/基础/技能石/血脉」分组与队伍编辑技能池筛选（对齐 Flutter SkillPool）。
     */
    suspend fun skillsForFormWithMethod(formUid: String): List<Skill> = withContext(Dispatchers.IO) {
        Log.d("LoyShowdown", "[PetRepository.skillsForFormWithMethod] 开始查询: formUid=$formUid")
        // 2026-12-03（DBT-DATA-086）：旧 7999xxx → 协议 id 归一，并按「规范 id + 学习方式」去重
        //（同一技能旧/新两套 id 各一条时，技能池/picker 不再出现两个同名项；不同学习方式保留）。
        val seen = HashSet<String>()
        val result = querySkillsForFormWithMethod(formUid).mapNotNull { row ->
            val id = SkillNameFixes.canonicalGameId(row.id.toInt())
            if (id <= 0) return@mapNotNull null
            val key = "$id|${row.learnMethod.orEmpty()}"
            if (!seen.add(key)) return@mapNotNull null
            Skill(
                id = id,
                name = SkillNameFixes.canonical(id, row.name),
                power = row.power,
                type = row.type,
                category = row.category,
                priority = row.priority,
                cost = row.cost,
                maxHits = row.maxHits.toInt().takeIf { it > 0 },
                transmission = row.transmission,
                description = row.description,
                learnMethod = row.learnMethod,
                learnLevel = row.learnLevel,
                counterType = row.counterType,
                defenseDamageReduction = row.defenseDamageReduction,
                counterDamageMultiplier = row.counterDamageMultiplier,
                counterPowerBonus = row.counterPowerBonus,
                counterHitMultiplier = row.counterHitMultiplier,
                counterHitOverride = row.counterHitOverride,
                // 2026-08-24 数据契约缺口：skill_uid / power_type / power_description。
                skillUid = row.skillUid,
                powerType = row.powerType,
                powerDescription = row.powerDescription,
            )
        }
        Log.d("LoyShowdown", "[PetRepository.skillsForFormWithMethod] 查询完成: count=${result.size}")
        result
    }

    /**
     * 查询特性描述（Rust Core 查 traits 表）。
     *
     * ⚠️ ADR-262：按**名字**查在同名不同效果时会取到任意一条（如「游戏的本质」1~6 / 1~20），
     * 仅作旧数据兜底；已知 `traitUid` 时请用 [traitDescriptionByUid]。
     */
    suspend fun traitDescription(traitName: String): String? = withContext(Dispatchers.IO) {
        Log.d("LoyShowdown", "[PetRepository.traitDescription] 开始查询: traitName=$traitName")
        val result = queryTraitByName(traitName)?.description
        Log.d("LoyShowdown", "[PetRepository.traitDescription] 查询结果: found=${result != null}")
        result
    }

    /**
     * 按特性身份键取描述（ADR-262 正确路径）。
     *
     * @param traitUid `traits.trait_uid`（来自 `PetForm.traitUid`）
     * @param fallbackName uid 缺失/查不到时的兜底名字（旧数据；会走 [traitDescription]）
     */
    suspend fun traitDescriptionByUid(traitUid: String?, fallbackName: String? = null): String? =
        withContext(Dispatchers.IO) {
            if (!traitUid.isNullOrBlank()) {
                val byUid = queryTraitByUid(traitUid)?.description
                if (!byUid.isNullOrBlank()) return@withContext byUid
                Log.w("LoyShowdown", "[PetRepository.traitDescriptionByUid] uid 未命中，回退名字: $traitUid")
            }
            if (fallbackName.isNullOrBlank()) {
                null
            } else {
                queryTraitByName(fallbackName)?.description
            }
        }

    /**
     * 特性名 → 描述 懒加载缓存查询（多条件搜索「按特性描述匹配」用，2026-09-03）。
     *
     * 背景：特性描述仅能经 Rust FFI 单条反查（queryTraitByName），全量形态逐条查询
     * 会产生数百次 FFI 往返。本方法对同一特性名只查询一次，之后内存命中；
     * 未找到的描述也缓存为空串（避免对不存在特性反复查询）。
     *
     * 线程约束：调用方为单后台协程顺序遍历（PetListViewModel 多条件搜索），
     * 无并发写冲突；未做并发防护。
     */
    private val traitDescriptionCache = mutableMapOf<String, String>()

    suspend fun traitDescriptionCached(traitName: String): String = withContext(Dispatchers.IO) {
        traitDescriptionCache.getOrPut(traitName) {
            queryTraitByName(traitName)?.description.orEmpty()
        }
    }

    /**
     * 特性元信息（描述 + 是否多效果容器）。
     *
     * 术语反向查找（`TermGlossaryDetailViewModel`）需要「特性描述」与「是否容器」两项，
     * 二者同源（同一行 `traits`）；合并为一次查询，避免同一 traitName 触发两次 FFI 往返。
     *
     * @param traitName 特性名（`PetForm.traitName`）
     * @param description 特性描述；特性不存在时为空串
     * @param isEffectContainer 是否多效果容器（为真时描述由多条独立效果组成）
     */
    data class TraitMeta(val description: String, val isEffectContainer: Boolean)

    /** 特性名 → 元信息缓存（对齐 [traitDescriptionCache] 的懒加载语义）。 */
    private val traitMetaCache = mutableMapOf<String, TraitMeta>()

    /**
     * 特性名 → 元信息 懒加载缓存查询（术语反向查找用，2026-09-14）。
     *
     * 未命中的特性名缓存为「空描述 + 非容器」——空描述不含任何关键词，与「未查询到」
     * 在下游匹配语义上等价，故可安全缓存以避免对不存在特性反复 FFI 查询。
     */
    suspend fun traitMetaCached(traitName: String): TraitMeta = withContext(Dispatchers.IO) {
        traitMetaCache.getOrPut(traitName) {
            queryTraitByName(traitName)?.let {
                TraitMeta(description = it.description.orEmpty(), isEffectContainer = it.isEffectContainer)
            } ?: TraitMeta(description = "", isEffectContainer = false)
        }
    }

    /**
     * 搜索精灵（按名称或形态名称模糊匹配）。
     */
    suspend fun searchPets(query: String): List<PetForm> {
        return petCache.filter {
            it.petName.contains(query, ignoreCase = true) ||
                it.formName.contains(query, ignoreCase = true)
        }
    }

    /**
     * 通过精灵名 + 形态名反查 PetForm.id（form_uid 字符串）。
     *
     * 精确匹配（petName + formName 均完全一致）优先；无精确匹配时
     * 回退到仅 petName 匹配的首个非首领形态（兜底语义：形态名不完全一致时
     * 仍能定位到对应精灵）。
     *
     * 返回空串表示未找到（对齐 RecognizedPet.formId="" 表示未知的语义）。
     *
     * 2026-09-07（类型修复）：原实现用 `exact.id.toIntOrNull() ?: 0` 把 form_uid
     * 十六进制字符串（如 `96a1980085f510c1`）强行转 Int，恒失败返回 0，导致引擎
     * 因空队伍无法启动。PetForm.id 本就是 form_uid 字符串，此处应直接回传字符串，
     * 与下游 getPetById/form_uid 键语义一致。
     */
    suspend fun findFormIdByName(petName: String, formName: String): String {
        // 归一化：OCR 可能在字间插入空格（如「水 泡壳」），比较前统一去空白（含全角），
        // 避免精确匹配/回退匹配因空格而失败。DB 内经此归一化不影响既有名称（如「十字 蝌蚪」「友 爱天天」）。
        val normName = normalizePetName(petName)
        // 精确匹配：petName + formName 均一致。
        // 当 formName 为空时仅命中 form_name 本身为空的默认形态（如「锥尾羊」id=37）。
        val exact = petCache.find { normalizePetName(it.petName) == normName && it.formName == formName }
        if (exact != null) {
            Log.i("LoyFloating", "[findFormIdByName] petName=$petName norm=$normName formName=$formName cache=${petCache.size} 精确命中 formId=${exact.id}")
            return exact.id
        }
        // 回退：仅 petName 匹配，取首个非首领形态（兼容 OCR 形态名缺失/不完全一致）
        val fallback = petCache.find { normalizePetName(it.petName) == normName && it.formType != "leader" }
        Log.i("LoyFloating", "[findFormIdByName] petName=$petName norm=$normName formName=$formName cache=${petCache.size} 精确未中 兜底=${fallback?.id ?: "null"}")
        return fallback?.id.orEmpty()
    }

    /**
     * 归一化精灵名：去空白 + 繁→简折叠，供名称匹配兜底使用。
     *
     * 2026-09-17 真机缺陷修复：OCR 在繁体字体下会输出繁体精灵名（如「無敵戰神」），
     * 而库内/队伍内多为简体，仅去空白无法命中 → 反查失败、槽位空置。
     * 折叠经 [NameNormalizer]（单一真相源在 Rust Core，L1-016 / L1-018），
     * **仅用于比较键**，不写回任何展示字段（[PetForm.petName] 保持库内原值）。
     */
    private fun normalizePetName(name: String): String =
        NameNormalizer.tradToSimp(name.replace(WHITESPACE_REGEX, ""))

    /**
     * form 级形态解析（ADR-064 AD-3；广场导入 / 快照重建消费）。
     *
     * 与 [findFormIdByName] 的区别（**禁止混用**）：后者的 fallback 是「取首个非首领形态」，
     * 会在形态名缺失时把同族不同形态折叠到同一 form；本函数按 **form 级**判定
     * （CORR-RECOG-003），回退目标为**默认形态**（`formType == "default"`），
     * 与 Web `PlazaLineupPickerDialog` 的 `forms.find(formName) ?? mainForm` 口径一致。
     *
     * 匹配三步（全程只比较归一化键，不写回展示字段）：
     * 1. `petName` 精确 + `formName` 非空且精确 → 命中该形态；
     * 2. `formName` 为空或未命中 → 该精灵 `formType == "default"` 的形态（Web mainForm 等价物）；
     * 3. 该精灵不存在 → null（调用方跳过）。
     *
     * `formName` 归一化（去空白 + 繁→简）仅作比较键，与 [normalizePetName] 同源；
     * 形态名互异性在归一化后仍保持，不产生跨形态折叠。
     */
    suspend fun resolveFormByName(petName: String, formName: String): PetForm? {
        val normName = normalizePetName(petName)
        if (normName.isEmpty()) return null
        val candidates = petCache.filter { normalizePetName(it.petName) == normName }
        if (candidates.isEmpty()) {
            Log.i("LoyFloating", "[resolveFormByName] petName=$petName 未命中图鉴")
            return null
        }
        val normForm = normalizePetName(formName)
        if (normForm.isNotEmpty()) {
            val exact = candidates.find { normalizePetName(it.formName) == normForm }
            if (exact != null) {
                Log.i("LoyFloating", "[resolveFormByName] petName=$petName formName=$formName 精确命中 id=${exact.id}")
                return exact
            }
        }
        // 默认形态回退（Web mainForm 等价；formType 为权威字段，见 PetForm 注释）
        val fallback = candidates.find { it.formType == "default" } ?: candidates.firstOrNull()
        Log.i(
            "LoyFloating",
            "[resolveFormByName] petName=$petName formName=$formName 形态未命中→默认形态 id=${fallback?.id ?: "null"}",
        )
        return fallback
    }

    /**
     * 按属性筛选精灵。
     */
    suspend fun getPetsByType(type: String): List<PetForm> {
        return petCache.filter {
            it.primaryType == type || it.secondaryType == type
        }
    }

    /**
     * game embed 精灵引用解析（B58 · 欠账清单 §B58；对齐 Web `articleGameEmbed.resolvePetId`）。
     *
     * 匹配顺序：① [formUid] 精确匹配（快照期写入的稳定标识）；② 未命中或为空 →
     * [resolveFormByName]（petName + formName → 默认形态回退）。
     * 未命中返回 null（调用方静默不跳转，卡片仍可展示）。
     *
     * 调用方须先 [initialize]（缓存未加载时 uid/名称匹配恒落空）。
     */
    suspend fun resolveFormForEmbed(formUid: String, petName: String, formName: String): PetForm? {
        if (formUid.isNotBlank()) {
            petCache.find { it.id == formUid }?.let { return it }
        }
        return resolveFormByName(petName, formName)
    }

    /**
     * game embed 技能引用解析（B58；对齐 Web `articleGameEmbed.resolveSkillId`）。
     *
     * 匹配顺序：① [skillUid] 精确匹配（`Skill.skillUid` 内容哈希，与 Web
     * `skillCatalog.skillUid` 同源）；② 未命中或为空 → 技能名匹配（首个命中；
     * 同名技能取字典序首项，与 Web `find` 首个命中同口径）。
     *
     * 调用方须先 [initialize]；未命中返回 null（调用方静默不跳转）。
     */
    suspend fun findSkillIdForEmbed(skillUid: String, skillName: String): Int? {
        if (skillUid.isNotBlank()) {
            skillCache.find { it.skillUid == skillUid }?.let { return it.id }
        }
        return skillCache.find { it.name == skillName }?.id
    }

    /**
     * 获取所有技能列表。
     */
    suspend fun getAllSkills(): List<Skill> {
        Log.d("LoyShowdown", "[PetRepository.getAllSkills] 查询结果: count=${skillCache.size}")
        return skillCache
    }

    /**
     * 按 ID 获取单个技能（从缓存查找）。
     */
    suspend fun getSkillById(id: Int): Skill? {
        // 2026-12-25：调用方可能传旧本地 id（旧存档/旧路由）→ 缓存按协议 id 建键，查询侧归一。
        val cid = SkillNameFixes.canonicalGameId(id)
        val result = skillCache.find { it.id == cid }
        Log.d("LoyShowdown", "[PetRepository.getSkillById] id=$id canonical=$cid, found=${result != null}")
        return result
    }

    /**
     * 获取所有术语（Rust Core 查询 term_glossaries 表）。
     *
     * 返回按 uid 排序的全量术语列表。双保险：FFI 异常时返回空列表。
     */
    suspend fun getAllTerms(): List<TermGlossary> = withContext(Dispatchers.IO) {
        Log.d("LoyShowdown", "[PetRepository.getAllTerms] 开始查询")
        try {
            val result = queryAllTerms().map { TermGlossary.fromTermRow(it) }
            Log.i("LoyShowdown", "[PetRepository.getAllTerms] 查询完成: count=${result.size}")
            result
        } catch (e: Exception) {
            Log.e("LoyShowdown", "[PetRepository.getAllTerms] 查询异常: $e")
            emptyList()
        }
    }

    /**
     * 根据 uid 查询单个术语。
     *
     * 返回 null 表示未找到。双保险：FFI 异常时返回 null。
     */
    suspend fun getTermByUid(uid: String): TermGlossary? = withContext(Dispatchers.IO) {
        Log.d("LoyShowdown", "[PetRepository.getTermByUid] 开始查询: uid=$uid")
        try {
            val result = queryTermByUid(uid)?.let { TermGlossary.fromTermRow(it) }
            Log.d("LoyShowdown", "[PetRepository.getTermByUid] 查询结果: found=${result != null}")
            result
        } catch (e: Exception) {
            Log.e("LoyShowdown", "[PetRepository.getTermByUid] 查询异常: $e")
            null
        }
    }

    /**
     * 根据官方术语编号（正文标记 `<desc_id=N>` 的 N）查询单个术语。
     *
     * 技能 / 精灵描述里的可点击名词标记 **100% 使用 `<desc_id=N>` 形态**，
     * 因此名词弹解释链路依赖本方法（而非 [getTermByUid]）。
     * 返回 null 表示未找到或该名词未登记官方编号。双保险：FFI 异常时返回 null。
     */
    suspend fun getTermByDescId(descId: Long): TermGlossary? = withContext(Dispatchers.IO) {
        Log.d("LoyShowdown", "[PetRepository.getTermByDescId] 开始查询: descId=$descId")
        try {
            val result = queryTermByDescId(descId)?.let { TermGlossary.fromTermRow(it) }
            Log.d("LoyShowdown", "[PetRepository.getTermByDescId] 查询结果: found=${result != null}")
            result
        } catch (e: Exception) {
            Log.e("LoyShowdown", "[PetRepository.getTermByDescId] 查询异常: $e")
            null
        }
    }

    // ── 共鸣魔法 / 技能效果 / 特性效果（2026-08-25 P0 数据源闭环） ──

    /**
     * 获取全部共鸣魔法（Rust Core 查询 resonance_magics 表，按 sort_order 升序）。
     *
     * 返回**含未上线**的全量清单；UI 层经 [ResonanceMagic.isReleased] 过滤已上线。
     * 双保险：FFI 异常时回退内置常量（仅 3 条已上线）。
     */
    suspend fun resonanceMagics(): List<ResonanceMagic> = withContext(Dispatchers.IO) {
        Log.d("LoyShowdown", "[PetRepository.resonanceMagics] 开始查询")
        try {
            val result = queryResonanceMagics().map { ResonanceMagic.fromResonanceMagicRow(it) }
            Log.i("LoyShowdown", "[PetRepository.resonanceMagics] 查询完成: count=${result.size}")
            result
        } catch (e: Exception) {
            Log.e("LoyShowdown", "[PetRepository.resonanceMagics] 查询异常，回退常量: $e")
            ResonanceMagics.ALL
        }
    }

    /**
     * 按道具 ID 查询单个共鸣魔法（阵容码 magicId 反查）。
     * 返回 null 表示未知魔法。双保险：FFI 异常时查内置常量兜底。
     */
    suspend fun resonanceMagicByItemId(itemId: Int): ResonanceMagic? = withContext(Dispatchers.IO) {
        Log.d("LoyShowdown", "[PetRepository.resonanceMagicByItemId] itemId=$itemId")
        try {
            queryResonanceMagicByItemId(itemId.toLong())?.let { ResonanceMagic.fromResonanceMagicRow(it) }
        } catch (e: Exception) {
            Log.e("LoyShowdown", "[PetRepository.resonanceMagicByItemId] 查询异常，回退常量: $e")
            ResonanceMagics.byItemId(itemId)
        }
    }

    /**
     * 查询某技能的完整结构化效果（Rust Core 查询 skill_effects 表，按 effect_index 升序）。
     * 无效果返回空列表。双保险：FFI 异常返回空列表。
     */
    suspend fun skillEffects(skillUid: String): List<SkillEffect> = withContext(Dispatchers.IO) {
        Log.d("LoyShowdown", "[PetRepository.skillEffects] skillUid=$skillUid")
        try {
            querySkillEffects(skillUid).map { SkillEffect.fromSkillEffectRow(it) }
        } catch (e: Exception) {
            Log.e("LoyShowdown", "[PetRepository.skillEffects] 查询异常: $e")
            emptyList()
        }
    }

    /**
     * 查询某特性的完整结构化效果（Rust Core 查询 trait_effects 表，按 effect_index 升序）。
     * 无效果返回空列表。双保险：FFI 异常返回空列表。
     */
    suspend fun traitEffects(traitUid: String): List<TraitEffect> = withContext(Dispatchers.IO) {
        Log.d("LoyShowdown", "[PetRepository.traitEffects] traitUid=$traitUid")
        try {
            queryTraitEffects(traitUid).map { TraitEffect.fromTraitEffectRow(it) }
        } catch (e: Exception) {
            Log.e("LoyShowdown", "[PetRepository.traitEffects] 查询异常: $e")
            emptyList()
        }
    }

    /**
     * 按特性名查询完整结构化效果（Rust FFI join traits.name → trait_effects；
     * PetForm 无 trait_uid 字段，详情页直接以 traitName 拉取）。
     * 无效果返回空列表。双保险：FFI 异常返回空列表。
     */
    suspend fun traitEffectsByTraitName(traitName: String): List<TraitEffect> = withContext(Dispatchers.IO) {
        Log.d("LoyShowdown", "[PetRepository.traitEffectsByTraitName] traitName=$traitName")
        try {
            queryTraitEffectsByName(traitName).map { TraitEffect.fromTraitEffectRow(it) }
        } catch (e: Exception) {
            Log.e("LoyShowdown", "[PetRepository.traitEffectsByTraitName] 查询异常: $e")
            emptyList()
        }
    }

    /**
     * 查询学习某技能的全部精灵形态（Rust Core 反查 pet_form_skills）。
     */
    suspend fun formsBySkill(skillId: Int): List<SkillLearner> = withContext(Dispatchers.IO) {
        Log.d("LoyShowdown", "[PetRepository.formsBySkill] 开始查询: skillId=$skillId")
        val canonical = SkillNameFixes.canonicalGameId(skillId)
        if (canonical <= 0) return@withContext emptyList()
        // 2026-12-25：学习面链接仍可能落在旧 7999xxx 与协议两套 id（DBT-DATA-086 B2 数据
        // 迁移待落）——按规范 id 合并查询并按 (formUid, learnMethod) 去重；否则撞鬼/冷凝等
        // 按协议 id 反查恒为空（"无精灵可学习"）。
        val queryIds = listOf(canonical) + SkillNameFixes.legacyGameIdsOf(canonical)
        val seen = HashSet<String>()
        val result = ArrayList<SkillLearner>()
        for (qid in queryIds) {
            for (row in uniffi.loy_showdown_ffi.queryFormsBySkill(qid.toUInt())) {
                val key = "${row.formUid}|${row.learnMethod}"
                if (!seen.add(key)) continue
                result.add(
                    SkillLearner(
                        formUid = row.formUid,
                        petName = row.petName,
                        formName = row.formName,
                        primaryType = row.primaryType,
                        learnMethod = row.learnMethod,
                        learnLevel = row.learnLevel,
                    ),
                )
            }
        }
        Log.i("LoyShowdown", "[PetRepository.formsBySkill] 查询完成: count=${result.size}")
        result
    }

    // ── 映射查询方法（Rust Core FFI 直查种子库） ──

    /**
     * 按 game_skill_id 查询本地技能（Rust schema：skills.id 即 game_skill_id，
     * 直接查种子库 seed_rust.db，不再经 team_db.game_skill_id_maps 映射表）。
     * 返回 null 表示本地无该技能（未知映射场景）。
     */
    suspend fun getSkillByGameId(gameSkillId: Int): Skill? = withContext(Dispatchers.IO) {
        // 2026-12-03（DBT-DATA-086）：旧 7999xxx 本地 id 单向收敛到协议 id（阵容码/扫码/分享同入口）。
        val gid = SkillNameFixes.canonicalGameId(gameSkillId)
        Log.d(TAG, "[getSkillByGameId] gameSkillId=$gameSkillId canonical=$gid")
        var row = uniffi.loy_showdown_ffi.querySkillByGameId(gid.toUInt())
        if (row == null) {
            // 2026-12-25：协议 id 行可能尚未进库（9 个技能只有旧 7999xxx 行）→ 回退旧 id 查。
            for (legacy in SkillNameFixes.legacyGameIdsOf(gid)) {
                row = uniffi.loy_showdown_ffi.querySkillByGameId(legacy.toUInt())
                if (row != null) break
            }
        }
        row?.let { canonicalizeSkill(it.toSkill()) }
    }

    /** 按 game_base_conf_id 查询本地精灵。
     *
     * 2026-08-27（系统级映射修复）：经 seed_rust.db 的 `game_pet_id_maps` 映射表
     * （game_base_conf_id → form_uid，对齐 Flutter findLocalPetFormUidByGameId）。
     * 历史教训：旧实现直查 pet_forms.game_pet_id 列，该列部分形态为 pak baseConfId
     * 与阵容码 baseConfId 不同命名空间 → 真实阵容码导入时精灵全部判「未知映射」。
     * 返回 null 表示本地无该精灵（未知映射场景）。
     */
    suspend fun getPetByGameId(gameBaseConfId: Int): PetForm? = withContext(Dispatchers.IO) {
        Log.d(TAG, "[getPetByGameId] gameBaseConfId=$gameBaseConfId")
        val row = uniffi.loy_showdown_ffi.queryPetByGameId(gameBaseConfId.toUInt())
        row?.let { it.toPetForm() }
    }

    /**
     * 按精灵名兜底查找默认形态（对齐 Flutter `defaultFormByName`，阵容码 Phase B 按名兜底用）。
     *
     * 语义：匹配 pet_name 的形态中，优先 `form_type == "default"`（唯一默认形态）；
     * 无 default 时取首个非首领形态；均无 → null。
     */
    suspend fun findFormByName(petName: String): PetForm? {
        val byName = petCache.filter { it.petName == petName }
        return byName.firstOrNull { it.formType == "default" }
            ?: byName.firstOrNull { it.formType != "leader" }
            ?: byName.firstOrNull()
    }

    /**
     * 形态级自愈（2026-10-14，与 Web `refineFormBySkillCoverage` 同构）：同名候选形态中
     * 按「解码技能 ⊆ 形态技能池」覆盖择优纠偏。同名多形态（乌拉塔 极昼/极夜）靠名字
     * 无法区分（含 [findFormByName] 按名兜底的任意取向），技能池是形态级硬证据。
     *
     * 裁决规则见 [FormSkillCoverage.pick]（唯一最优且严格更好才切；无证据维持）。
     * 单候选物种零额外查询；多候选每形态一次 [skillsForForm]。
     */
    suspend fun refineFormBySkillCoverage(
        current: PetForm,
        decodedSkillIds: List<Int>,
        randomSkillGid: Int? = null,
    ): PetForm {
        val candidates = petCache.filter { it.petName == current.petName && it.formType != "leader" }
        if (candidates.size <= 1) return current
        val currentIdx = candidates.indexOfFirst { it.id == current.id }
        if (currentIdx < 0) return current
        val pools = candidates.map { c -> skillsForForm(c.id).map { it.id }.toSet() }
        val picked = FormSkillCoverage.pick(
            candidateIds = candidates.map { it.id },
            pools = pools,
            decodedSkillGids = decodedSkillIds,
            currentIdx = currentIdx,
            randomSkillGid = randomSkillGid,
        )
        return candidates[picked]
    }

    /**
     * 按技能名兜底查找（对齐 Flutter `skillByName`，阵容码 Phase B 技能按名兜底用）。
     * 精确名匹配；无结果时退化到忽略大小写匹配。
     */
    suspend fun findSkillByName(skillName: String): Skill? {
        val exact = skillCache.firstOrNull { it.name == skillName }
        if (exact != null) return exact
        return skillCache.firstOrNull { it.name.equals(skillName, ignoreCase = true) }
    }

    /**
     * 按权威库 form_uid 精确查找形态（ADR-057 映射手动更正消费：
     * 用户手动补选 / ≥3 账号晋升的全局更正以 form_uid 锚定目标）。
     * PetForm.id 即种子库 form_uid（见 PetForm 定义注释）。
     */
    fun getPetByFormUid(formUid: String): PetForm? = petCache.firstOrNull { it.id == formUid }

    /** 按 skill_uid 精确查找技能（ADR-057 映射手动更正消费）。 */
    fun getSkillByUid(skillUid: String): Skill? = skillCache.firstOrNull { it.skillUid == skillUid }

    /**
     * 全量技能目录快照（ADR-057 缺失技能补选搜索用；缓存未加载时为空列表，
     * 调用方走 initialize() 后再取）。
     */
    fun allSkillsSnapshot(): List<Skill> = skillCache.toList()

    /**
     * 按本地 form_uid 反查游戏 baseConfId（阵容码导出用，对齐 Flutter
     * findGameBaseConfIdByLocal：优先玩家版本 is_player_version=1，再取最大 id）。
     * 返回 null 表示本地无该精灵的映射（跳过导出）。
     */
    suspend fun getGameBaseConfIdByLocal(formUid: String): Int? = withContext(Dispatchers.IO) {
        Log.d(TAG, "[getGameBaseConfIdByLocal] formUid=$formUid")
        val raw = try {
            uniffi.loy_showdown_ffi.queryGameBaseConfIdByLocal(formUid)
        } catch (e: Throwable) {
            Log.e(TAG, "[getGameBaseConfIdByLocal] FFI 异常: $e")
            null
        }
        Log.d(TAG, "[getGameBaseConfIdByLocal] formUid=$formUid -> $raw")
        raw?.toInt()
    }

    // ── 映射补丁相关方法（Rust Core FFI 写入种子库） ──

    /**
     * 更新技能 game_skill_id 映射（未知映射场景）。
     * 委托 Rust Core FFI 直接修改种子库 skills 表（id=old_id → id=new_id，
     * 同步 pet_form_skills 外键引用）。
     */
    suspend fun updateSkillGameId(oldGameId: Int, newGameId: Int): Boolean = withContext(Dispatchers.IO) {
        Log.d(TAG, "[updateSkillGameId] $oldGameId → $newGameId")
        uniffi.loy_showdown_ffi.updateSkillGameId(oldGameId.toUInt(), newGameId.toUInt())
    }

    /**
     * 应用错误映射双向调整（错误映射场景，事务内原子执行）。
     * 委托 Rust Core FFI 将种子库 id=new_game_id 行纠正为 target 技能权威数据
     * （效果字段取自库内 name=target_name 的权威行）。
     */
    suspend fun applyWrongMappingFix(
        targetName: String,
        mappedName: String,
        newGameId: Int,
        clearedGameId: Int,
    ): Boolean = withContext(Dispatchers.IO) {
        Log.d(TAG, "[applyWrongMappingFix] $targetName ← $newGameId, $mappedName → $clearedGameId")
        uniffi.loy_showdown_ffi.applyWrongMappingFix(
            targetName, mappedName, newGameId.toUInt(), clearedGameId.toUInt(),
        )
    }

    /**
     * 更新精灵 game_base_conf_id 映射（未知映射场景）。
     * 委托 Rust Core FFI 直接更新种子库 pet_forms.game_pet_id 列。
     */
    suspend fun updatePetGameId(oldGameId: Int, newGameId: Int): Boolean = withContext(Dispatchers.IO) {
        Log.d(TAG, "[updatePetGameId] $oldGameId → $newGameId")
        uniffi.loy_showdown_ffi.updatePetGameId(oldGameId.toUInt(), newGameId.toUInt())
    }

    /**
     * 获取 app_meta 值。
     * 委托 Rust Core FFI 读取 team_db.app_meta 表。
     */
    suspend fun getAppMeta(key: String): String? = withContext(Dispatchers.IO) {
        Log.d(TAG, "[getAppMeta] key=$key")
        uniffi.loy_showdown_ffi.getAppMeta(key)
    }

    /**
     * 设置 app_meta 值（UPSERT）。
     * 委托 Rust Core FFI 写入 team_db.app_meta 表。
     */
    suspend fun setAppMeta(key: String, value: String): Boolean = withContext(Dispatchers.IO) {
        Log.d(TAG, "[setAppMeta] key=$key")
        uniffi.loy_showdown_ffi.setAppMeta(key, value)
    }

    /**
     * 内置 mock 数据（兜底用）。
     *
     * 仅当 Rust Core / 种子库不可用时启用；正常构建将加载 594 精灵 / 558 技能真实数据。
     */
    private fun loadMockData() {
        petCache.addAll(
            listOf(
                PetForm("1", 1, "迪莫", "普通形态", "light", null, 100, 80, 70, 75, 65, 90, "光明之躯", "光之统领"),
                PetForm("2", 2, "水灵", "普通形态", "water", null, 110, 60, 85, 80, 90, 70, "激流", "海洋之主"),
                PetForm("3", 3, "火花", "普通形态", "fire", null, 90, 95, 70, 60, 65, 100, "猛火", "烈焰之王"),
                PetForm("4", 4, "草王", "普通形态", "grass", null, 120, 55, 90, 85, 95, 50, "茂盛", "森林之灵"),
                PetForm("5", 5, "电王", "普通形态", "electric", null, 95, 70, 100, 65, 70, 110, "静电", "雷霆之主"),
                PetForm("6", 6, "冰龙", "普通形态", "ice", "dragon", 105, 85, 95, 70, 80, 85, "寒冰之躯", "极寒领主"),
            ),
        )
        skillCache.addAll(
            listOf(
                Skill(1, "聚能", 0, "normal", "status", 0, 0, null),
                Skill(2, "撞击", 40, "normal", "physical", 0, 2, 1),
                Skill(3, "光之冲击", 90, "light", "magical", 1, 5, 1),
                Skill(4, "水炮", 110, "water", "magical", 0, 7, 1),
                Skill(5, "火焰喷射", 85, "fire", "magical", 0, 5, 1),
                Skill(6, "飞叶快刀", 55, "grass", "physical", 0, 3, 1),
                Skill(7, "十万伏特", 90, "electric", "magical", 0, 5, 1),
                Skill(8, "冰冻光束", 90, "ice", "magical", 0, 5, 1),
            ),
        )
    }
}