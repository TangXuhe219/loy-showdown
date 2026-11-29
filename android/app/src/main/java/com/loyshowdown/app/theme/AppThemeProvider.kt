package com.loyshowdown.app.theme

import android.content.Context
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import com.loyshowdown.core.data.SettingsDataStore
import com.loyshowdown.core.data.ThemeOverridesData
import com.loyshowdown.core.ui.theme.LoyThemeSpec
import com.loyshowdown.core.ui.theme.ThemePackData
import com.loyshowdown.core.ui.theme.ThemeRegistry
import com.loyshowdown.core.ui.theme.isSystemDark
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext

/**
 * 应用主题模式提供者 —— 跨组合树（主 Activity / Service 浮窗）的单一主题真相源。
 *
 * 背景（2026-09-25 修复「浮窗不跟随外观设置」）：主壳经 [com.loyshowdown.app.viewmodel.ThemeViewModel]
 * 消费用户覆写，而 Service 浮窗是独立组合树（ComposeView in WindowManager），拿不到
 * Activity 级 ViewModel；此前恒按系统深浅色渲染，用户强制日间/夜间时浮窗与主 UI 分叉。
 *
 * 实际实现效果：
 * - [init] 在 Application.onCreate 调用（与 LanguageManager.init 同型），订阅
 *   SettingsDataStore(theme_mode) 单一真相源，映射为覆写三态写入 [darkThemeOverride]
 *   （mutableStateOf：组合中读取处可观察，主壳/浮窗切换主题即自动重组）；
 * - 组合上下文用 [resolveIsDark]（覆写优先，未设置回落系统深浅色）；
 * - 非组合即时求值（如面板 palette getter）同样消费 [resolveIsDark]。
 *
 * ✅ 符合 L1-005/014（状态提升全局容器）、L1-016（单一实现）、L1-018（规则值引擎/单一真相源读取）
 */
object AppThemeProvider {

    private val scope = CoroutineScope(SupervisorJob() + Dispatchers.Default)

    /** 覆写三态：null=跟随系统 / true=夜间 / false=日间。可观察（组合中读写自动重组）。 */
    var darkThemeOverride by mutableStateOf<Boolean?>(null)
        private set

    /** 当前主题包 id（ADR-274；默认 builtin.mist）。可观察。 */
    var themePackId by mutableStateOf("builtin.mist")
        private set

    /** 当前主题用户覆盖（ADR-274；null 字段 = 用主题包自身设定）。可观察。 */
    var themeOverrides by mutableStateOf(ThemeOverridesData())
        private set

    /** 已安装用户主题包（P3-Android；导入/删除后调 [refreshUserPacks] 刷新）。可观察。 */
    var userPacks by mutableStateOf<List<ThemePackData>>(emptyList())
        private set

    @Volatile
    private var initialized = false

    /**
     * 用户主题包就绪信号（2026-11-21 · B54-ANR · ADR-378 D4）：[init] 内的包扫描挪到 IO 后，
     * `themePackFlow` 的首次赋值必须等它完成，否则可能先拿到 `user.*` id 而该包尚未
     * [ThemeRegistry.registerUserPacks] ⇒ 首帧回落默认包且不会因此重组。
     * `finally` 保证加载失败也放行（降级为「无用户包」，与旧行为一致）。
     */
    private val userPacksReady = kotlinx.coroutines.CompletableDeferred<Unit>()

    /** Application.onCreate 调用一次；重复调用幂等。 */
    fun init(context: Context) {
        if (initialized) return
        initialized = true
        val app = context.applicationContext
        scope.launch {
            SettingsDataStore.themeModeFlow(app).collect { mode ->
                darkThemeOverride = when (mode) {
                    "DARK" -> true
                    "LIGHT" -> false
                    else -> null // SYSTEM 及未知值兜底：跟随系统
                }
            }
        }
        // ADR-274 P1-Android：主题包与覆盖同源订阅（浮窗独立组合树也因此跟随，无需新机制）
        //
        // 2026-11-21（ADR-378 D4）：用户主题包的扫描/读取/WCAG 校验原在 `init` 里同步执行
        //（`refreshUserPacks`），位于 Application.onCreate 主线程；StrictMode 实测为
        // DiskRead+DiskWrite 违规，且成本随用户导入包数量线性增长（上限 20 包 × 64KB +
        // 逐包对比度校验）。现挪到 IO，`themePackFlow` 首次赋值等 `userPacksReady` 后再落。
        scope.launch {
            try {
                val t0Ns = System.nanoTime()
                val packs = withContext(Dispatchers.IO) { ThemePackStore.loadAll(app) }
                ThemeRegistry.registerUserPacks(packs)
                userPacks = packs
                android.util.Log.i(
                    "LoyStartup",
                    "[startup-probe] 用户主题包 count=${packs.size} " +
                        "loadAll=${(System.nanoTime() - t0Ns) / 1_000_000}ms " +
                        "thread=${Thread.currentThread().name}",
                )
            } finally {
                userPacksReady.complete(Unit)
            }
        }
        scope.launch {
            userPacksReady.await()
            SettingsDataStore.themePackFlow(app).collect { themePackId = it }
        }
        scope.launch {
            SettingsDataStore.themeOverridesFlow(app).collect { themeOverrides = it }
        }
    }

    /** 当前生效深色态：用户覆写优先，未设置回落系统深浅色。 */
    fun resolveIsDark(context: Context): Boolean =
        darkThemeOverride ?: isSystemDark(context)

    /**
     * 重新载入用户主题包并注册到 [ThemeRegistry]（导入/删除后调用）。
     *
     * 同步执行（文件量级 ≤20 × 64KB）：设置页导入是用户主动动作，可接受短暂阻塞；
     * 不做 IO 于组合中（L1-009）。
     */
    fun refreshUserPacks(context: Context) {
        val app = context.applicationContext
        val packs = ThemePackStore.loadAll(app)
        ThemeRegistry.registerUserPacks(packs)
        userPacks = packs
    }

    /**
     * 当前主题解析结果（非组合上下文用：原生 View 浮窗 / Service）。
     * 组合内请直接读 [themePackId]/[themeOverrides] 并 remember，避免每帧解析。
     */
    fun currentSpec(context: Context): LoyThemeSpec =
        ThemeRegistry.resolve(
            packId = themePackId,
            isDark = resolveIsDark(context),
            radiusScale = themeOverrides.radiusScale,
            motionScale = themeOverrides.motionScale,
            fontFamily = themeOverrides.fontFamily,
        )
}
