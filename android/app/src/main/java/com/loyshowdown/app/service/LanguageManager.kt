package com.loyshowdown.app.service

import android.content.Context
import android.content.res.Configuration
import android.os.Build
import android.os.LocaleList
import androidx.core.os.LocaleListCompat
import com.loyshowdown.core.data.SettingsDataStore
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.channels.BufferOverflow
import kotlinx.coroutines.flow.MutableSharedFlow
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.launch
import kotlinx.coroutines.runBlocking
import java.util.Locale

/**
 * 应用语言管理器（ADR-010 S3；机制重做见 ADR-067，2026-09-25）。
 *
 * 背景（ADR-067 §1.1）：旧实现经 `AppCompatDelegate.setApplicationLocales` 切换，
 * 但该 API 要求 AppCompatActivity + AppCompat 主题，本项目为 ComponentActivity +
 * framework 主题 → 调用空转，设置页点了语言界面纹丝不动。
 *
 * 现机制（ADR-067 方案 B，保持 ComponentActivity 不动，按系统版本双路径）：
 * - **API 33+**：系统 `LocaleManager.applicationLocales`（官方 per-app language）。
 *   系统托管持久化并自动重建 Activity；[init] 时以系统值为准并镜像回写 DataStore，
 *   防止「用户在系统设置改的语言被 App 启动逻辑覆盖」。
 * - **API 26~32**：[MainActivity] 经 [wrapContext] 以 `createConfigurationContext`
 *   注入 Locale（attachBaseContext 包装）；切换后 [applyLanguage] 发 [recreateEvents]，
 *   MainActivity collect 后 `recreate()` 生效。持久化 = DataStore + 进程内 [cachedLang]
 *   （recreate 后免阻塞读取；进程冷启动缓存为空时同步读一次 DataStore，一次性磁盘 IO）。
 *
 * 语言值语义（2026-10-27 修正）：
 * - "zh-CN" → **强制中文**（33+ 写 zh-CN per-app locale；<33 注入 zh-CN Context）
 * - "en-US" → 强制英文（`values-en/`）
 *
 * 修正原因：旧实现把 "zh-CN" 当「跟随系统」（33+ 清空 LocaleList、<33 返回 base），
 * 在英文系统设备上选「中文」永远无效（系统 en 仍命中 values-en）。用户口径 =
 * 设置里选什么就显示什么，不提供「跟随系统」档。
 *
 * 首次启动（DataStore 为空且 33+ 系统未设置）：系统主语言为 "en" → 固化 "en-US"；
 * 其他 → 默认 "zh-CN"。
 *
 * ✅ 符合 L1-005（状态经容器/Manager 管理）、L2-017（Kotlin 编码规范）
 */
object LanguageManager {

    /** DataStore 中语言偏好的默认值（首次写入前的初始值）。 */
    private const val DEFAULT_LANG = "zh-CN"

    /** 英文偏好值（App 仅支持 zh-CN / en-US 两档）。 */
    private const val ENGLISH_LANG = "en-US"

    /**
     * Application 级协程作用域（Main 线程，随 App 存活；SupervisorJob 隔离单个任务失败）。
     *
     * 2026-08-31 冷启动优化：DataStore 首读异步执行，不阻塞 Application.onCreate 首帧。
     */
    private val appScope = CoroutineScope(SupervisorJob() + Dispatchers.Main.immediate)

    /**
     * <33 手动重建事件：[applyLanguage] 在低版本路径发射，MainActivity collect 后
     * `recreate()` 使包装 Context 重新生成。33+ 系统自动重建，不发射（防双重重建闪烁）。
     */
    val recreateEvents = MutableSharedFlow<Unit>(
        replay = 0,
        extraBufferCapacity = 1,
        onBufferOverflow = BufferOverflow.DROP_OLDEST,
    )

    /**
     * 进程内语言缓存：运行期切换时由 [applyLanguage] 写入，recreate 后
     * [wrapContext] 直接读取（免阻塞）；仅进程冷启动首次包装（缓存为 null）时
     * 才同步读一次 DataStore。主线程可见性由 @Volatile 保证（写读均在主线程）。
     */
    @Volatile
    private var cachedLang: String? = null

    private fun isSystemPath(): Boolean = Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU

    private fun systemLocaleManager(context: Context): android.app.LocaleManager =
        context.getSystemService(Context.LOCALE_SERVICE) as android.app.LocaleManager

    /**
     * 根据 lang 代码切换应用语言。
     *
     * - 33+：写系统 `applicationLocales`（en-US 强制；zh-CN 写空表 = 清除覆盖跟随系统），
     *   系统自动以新配置重建 Activity → 返回 false（调用方无需处理）。
     * - <33：更新进程内缓存并发 [recreateEvents] → 返回 true 表示已请求重建，
     *   新 Activity 将经 [wrapContext] 拿到新语言 Context。
     *
     * @return 是否需要调用方侧的 Activity 重建（仅 <33 返回 true）
     */
    fun applyLanguage(context: Context, lang: String): Boolean {
        cachedLang = lang
        if (isSystemPath()) {
            // 两档都显式写入（不再用空 LocaleList 表示中文——那会退化为跟随系统）。
            val tag = if (lang == ENGLISH_LANG) ENGLISH_LANG else DEFAULT_LANG
            systemLocaleManager(context).applicationLocales =
                LocaleList.forLanguageTags(tag)
            return false
        }
        recreateEvents.tryEmit(Unit)
        return true
    }

    /**
     * Activity `attachBaseContext` 的 Context 包装（仅 <33 生效；33+ 由系统注入 Locale，
     * 直接透传 base）。
     *
     * 进程冷启动（[cachedLang] 为空）时同步读一次 DataStore——一次性磁盘 IO 换取
     * 「首个 Activity 即以持久化语言渲染」；运行期 recreate 路径全走缓存，零 IO。
     */
    fun wrapContext(base: Context): Context {
        if (isSystemPath()) return base
        val lang = cachedLang ?: runBlocking {
            SettingsDataStore.languageFlow(base).first()
        }.also { cachedLang = it }
        // 两档都显式注入（旧实现中文直接返回 base = 跟随系统，英文系统下选中文无效）。
        val tag = if (lang == ENGLISH_LANG) ENGLISH_LANG else DEFAULT_LANG
        val config = Configuration(base.resources.configuration)
        config.setLocale(Locale.forLanguageTag(tag))
        return base.createConfigurationContext(config)
    }

    /**
     * App 启动时初始化，必须在 Application.onCreate() 中调用（而非 MainActivity），
     * 以确保 Locale 在所有 Activity 创建前就位。
     *
     * - 33+：系统 `applicationLocales` 非空 → 以系统值为准（归一为 zh-CN/en-US 两档）
     *   并镜像回写 DataStore（App 内设置页 UI 与系统一致）；系统为空 → 走 DataStore
     *   旧值（含首次系统语言检测）经 [applyLanguage] 首次写入系统。
     * - <33：读 DataStore（DataStore 为默认值时按系统语言自动固化 en-US，口径保留），
     *   结果仅更新 [cachedLang] 供 [wrapContext] 消费（无需主动重建——首个 Activity
     *   尚未创建）。
     */
    fun init(context: Context) {
        // 2026-11-21（B54 二期 ANR 登记收口 · ADR-378 D6）：整体挪到后台 Dispatchers.Default。
        // 实测 `LocaleManager.applicationLocales` 首次 binder 调用 + `SettingsDataStore.setLanguage`
        // 落盘在模拟器冷启占主线程约 266ms（startup-probe：onCreate 开始 +26ms → 语言 init +281ms）。
        // 语义不变：
        // - 33+：系统已在**进程启动时**应用 per-app locale，本函数只做「缓存 + 镜像 DataStore」；
        // - <33：[wrapContext] 依赖同步的 cachedLang，缓存为空时它自己 runBlocking 读一次
        //   DataStore（既有兜底路径原样保留），与本协程谁先完成都不影响结果。
        val app = context.applicationContext
        // 注意：appScope 是 `Main.immediate` —— 在主线程 `launch` 会**同步内联执行**
        //（immediate 的 isDispatchNeeded=false），这正是本段此前仍占主线程的原因。
        // 显式指定 Dispatchers.Default 才真正异步（DataStore 自带 IO 调度，binder 调用
        // 也不要求主线程）。
        appScope.launch(Dispatchers.Default) {
            if (isSystemPath()) {
                val lm = systemLocaleManager(app)
                if (!lm.applicationLocales.isEmpty) {
                    val lang = normalizeLang(lm.applicationLocales.get(0)!!.toLanguageTag())
                    cachedLang = lang
                    // 系统值为准 → 镜像 DataStore（设置页 collect 后显示与系统一致）；
                    // 33+ 无需再 applyLanguage（系统已在进程启动时应用 per-app locale）。
                    SettingsDataStore.setLanguage(app, lang)
                    return@launch
                }
            }
            val saved = SettingsDataStore.languageFlow(app).first()
            // 首次启动（DataStore 仍为默认值）：按系统语言固化一次；用户后续手选优先。
            val lang = if (saved == DEFAULT_LANG && Build.VERSION.SDK_INT < Build.VERSION_CODES.TIRAMISU) {
                val systemLang = detectSystemLanguage()
                if (systemLang != DEFAULT_LANG) {
                    SettingsDataStore.setLanguage(app, systemLang)
                    systemLang
                } else {
                    saved
                }
            } else {
                saved
            }
            // 33+ 系统 applicationLocales 为空时也要显式写一次——否则「已保存 zh-CN / en-US」
            // 与系统 per-app locale 不一致，首屏可能仍是系统语言。
            applyLanguage(app, lang)
        }
    }

    /** 归一化任意 BCP-47 tag 为 App 两档语言值（en* → en-US，其余 → zh-CN）。 */
    private fun normalizeLang(tag: String): String =
        if (Locale.forLanguageTag(tag).language == "en") ENGLISH_LANG else DEFAULT_LANG

    /**
     * 检测系统 Locale，返回对应的语言偏好值。
     *
     * 规则：系统主语言为 "en" → "en-US"；其他 → "zh-CN"。
     * 未来可扩展支持更多语言（如 "ja" → "ja-JP"）。
     */
    private fun detectSystemLanguage(): String {
        val locales = LocaleListCompat.getAdjustedDefault()
        if (locales.isEmpty) return DEFAULT_LANG
        val primary = locales[0] ?: return DEFAULT_LANG
        return if (primary.language == "en") ENGLISH_LANG else DEFAULT_LANG
    }
}
