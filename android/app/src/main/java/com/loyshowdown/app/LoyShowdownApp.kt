package com.loyshowdown.app

import android.app.Application
import android.net.Uri
import android.util.Log
import coil.ImageLoader
import coil.ImageLoaderFactory
import coil.map.Mapper
import coil.request.Options
import com.loyshowdown.core.data.repository.BattleUploadRepository
import com.loyshowdown.core.data.repository.EventTrackRepository
import com.loyshowdown.core.data.repository.MatchReportQueueRepository
import com.loyshowdown.core.data.repository.PetAliasRepository
import com.loyshowdown.app.service.ErrorReportService
import com.loyshowdown.app.service.LanguageManager
import dagger.hilt.EntryPoint
import dagger.hilt.InstallIn
import dagger.hilt.android.HiltAndroidApp
import dagger.hilt.android.EntryPointAccessors
import dagger.hilt.components.SingletonComponent
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.launch

/**
 * Hilt 依赖注入 Application。
 *
 * 替代原 MainApplication，增加 @HiltAndroidApp 注解以启用 Hilt 依赖注入。
 * 保留 Rust Core 原生库加载（System.loadLibrary("loy_showdown_ffi")）。
 *
 * 初始化（2026-08-24 新增）：
 * - [ErrorReportService] 全局崩溃捕获（A6 / ADR-002）：crash 后静默批量上报
 *   POST /client-errors/batch（匿名 + fingerprint 聚合），不阻塞系统崩溃流程。
 *
 * 初始化（2026-10-16 新增，ADR-129）：
 * - [PetAliasRepository.refresh] 启动拉取精灵别名清单（公开端点，匿名亦可）：
 *   补「WS `pet_alias` 广播只覆盖在线端」的冷启动缺口，失败静默（别名是增强，
 *   离线沿用 SharedPreferences 本地快照）。
 *
 * 图片资源加载（2026-08-27）：
 * - 全 App 的游戏图片组件（立绘/头像/技能图/特性图/属性图/共鸣魔法/buff 名词图等）
 *   统一以「相对 assets 路径」作为 Coil 模型（如 images/sprites/pets/JL_xxx.webp）。
 * - Coil 默认不识别无 scheme 的相对路径（assets 加载要求 file:///android_asset/ 前缀），
 *   导致所有图片全部落到失败占位。此处实现 [ImageLoaderFactory]，注册
 *   [AssetPathStringMapper] 把相对路径集中转换为 android_asset URI——
 *   单点修复所有组件，网络/内容 URI（http(s)://、content://、绝对路径）不受影响。
 *
 * ✅ 符合 L1-001~015，L2-005~018（Android Compose + Hilt DI）
 */
@HiltAndroidApp
class LoyShowdownApp : Application(), ImageLoaderFactory {

    /** 无 scheme 相对路径 → assets URI；其余原样放行（null = 交回默认 String→Uri 映射）。 */
    private object AssetPathStringMapper : Mapper<String, Uri> {
        override fun map(data: String, options: Options): Uri? {
            if (data.contains("://") || data.startsWith("/")) return null
            return Uri.parse("file:///android_asset/$data")
        }
    }

    override fun newImageLoader(): ImageLoader =
        ImageLoader.Builder(this)
            .components { add(AssetPathStringMapper) }
            .build()

    @EntryPoint
    @InstallIn(SingletonComponent::class)
    // internal：ErrorReportService / BattleUploadRepository 已 internal 化（M3 API 表面收敛，
    // ADR-009 §五），EntryPoint 仅 Application 自身使用，无需对外暴露。
    internal interface AppEntryPoint {
        fun errorReportService(): ErrorReportService
        /** ADR-027：对局上传队列（App 启动消费积压，登录后补传）。 */
        fun battleUploadRepository(): BattleUploadRepository
        /** ADR-296：全模式对局记录同步队列（App 启动补传离线期间积压的本机记录）。 */
        fun clientBattleRecordSync(): com.loyshowdown.core.data.repository.ClientBattleRecordSync
        /** ADR-296：本机对局历史（启动一次性回填升级前的旧局）。 */
        fun battleHistoryRepository(): com.loyshowdown.core.data.repository.BattleHistoryRepository
        /** OP1-17：对局结果上报队列（App 启动自动轮询消费，登录后补传）。 */
        fun matchReportQueueRepository(): MatchReportQueueRepository
        /** ADR-048：运营埋点仓库（App 启动发 launch 信标 + 启动 30s 轮询消费）。 */
        fun eventTrackRepository(): EventTrackRepository
        /** ADR-129：精灵别名本地仓库（App 启动拉取清单，补 WS 广播不持久化的冷启动缺口）。 */
        fun petAliasRepository(): PetAliasRepository
    }

    /** 启动期一次性任务作用域（IO；失败静默，不阻断启动）。 */
    private val startupScope = CoroutineScope(SupervisorJob() + Dispatchers.IO)

    private fun startupMark(label: String, t0Ns: Long) {
        Log.i(
            "LoyStartup",
            "[startup-probe] $label +${(System.nanoTime() - t0Ns) / 1_000_000}ms " +
                "thread=${Thread.currentThread().name}",
        )
    }

    override fun onCreate() {
        val t0Ns = System.nanoTime()
        super.onCreate()
        // [ADR-378 D7] 仅 debug：把主线程磁盘/网络访问打到 logcat（含调用栈），
        // 用于定位首启阻塞与长期回归；release 不安装（零运行时开销）。
        // 需要静音：adb shell setprop log.tag.StrictMode ERROR
        if (BuildConfig.DEBUG) {
            android.os.StrictMode.setThreadPolicy(
                android.os.StrictMode.ThreadPolicy.Builder()
                    .detectDiskReads()
                    .detectDiskWrites()
                    .detectNetwork()
                    .penaltyLog()
                    .build(),
            )
        }
        startupMark("onCreate 开始", t0Ns)
        // 初始化语言偏好（ADR-010 S3）：从 DataStore 读取并应用 Locale，
        // 必须在所有 Activity 创建前设置，确保资源加载使用正确语言。
        // [ADR-378 D6] init 自身已改后台（Dispatchers.Default），此处只剩函数调用开销。
        LanguageManager.init(this)
        startupMark("LanguageManager.init", t0Ns)
        // 初始化主题提供者（2026-09-25）：订阅 theme_mode 覆写供主壳/浮窗双组合树消费
        //（浮窗为独立组合树拿不到 Activity 级 ThemeViewModel，单一真相源在此）。
        com.loyshowdown.app.theme.AppThemeProvider.init(this)
        startupMark("AppThemeProvider.init", t0Ns)
        // Initialize Rust core (load native library)
        System.loadLibrary("loy_showdown_ffi")
        startupMark("loadLibrary", t0Ns)
        // 2026-10-25 Beta 启动闸：先按本地缓存播种（7 天内已通过 = 离线放行），
        // 再跟随登录态复查服务端（登录即查、登出即收回）。
        // [ADR-378 D3] 播种保留同步：这是 fail-closed 闸，UI/Service 会同步读
        // `CapabilityGate.isAllowed()`，不能等协程。
        com.loyshowdown.app.data.CapabilityGate.seedFromCache(this)
        startupMark("BetaGate", t0Ns)
        // 2026-11-21（B54 二期 ANR 登记收口 · ADR-378 D3）：以下全部是「best-effort、
        // 不得阻断启动」的后台初始化。旧写法虽然都是 fire-and-forget，但
        // `EntryPointAccessors.fromApplication` 在**调用线程**构造 Hilt 单例
        //（OkHttp / Retrofit / ErrorReportService / EventTrack…）⇒ 主线程被网络栈类加载
        // 占掉约 0.47s（模拟器 StrictMode 实测：+379ms loadLibrary → +846ms ErrorReport）。
        // 现统一派发到 startupScope(IO)：主线程只剩语言/主题订阅、loadLibrary 与 Beta 闸；
        // 各项失败静默、不阻断启动的语义零改动。
        startupScope.launch {
            installErrorReporting()
            startupMark("ErrorReport(IO)", t0Ns)
            // ADR-027：启动消费积压上传队列（登录 + 同意就绪时补传离线对局）。
            try {
                EntryPointAccessors.fromApplication(this@LoyShowdownApp, AppEntryPoint::class.java)
                    .battleUploadRepository()
                    .processPending()
            } catch (_: Exception) {
                // 队列消费失败不阻断启动（日志由 Repository 内部记录）。
            }
            // ADR-296：启动补传全模式对局记录（离线期间积压；未登录/空队列零开销）。
            try {
                EntryPointAccessors.fromApplication(this@LoyShowdownApp, AppEntryPoint::class.java)
                    .clientBattleRecordSync()
                    .flush()
            } catch (_: Exception) {
                // 补传失败不阻断启动（日志由 Sync 内部记录）。
            }
            // ADR-296：首次启动回填本机历史（升级前保存的局从未同步过；只做一次，服务端幂等）。
            startupScope.launch {
                runCatching {
                    val entry = EntryPointAccessors.fromApplication(
                        this@LoyShowdownApp,
                        AppEntryPoint::class.java,
                    )
                    entry.clientBattleRecordSync().backfill(entry.battleHistoryRepository().loadAll())
                }.onFailure {
                    Log.w("LoyShowdown", "本机历史回填失败（不阻断）: ${it.message}")
                }
            }
            // OP1-17：启动对局上报队列自动轮询（每 30s 消费到期退避任务；未登录保持 pending）。
            try {
                EntryPointAccessors.fromApplication(this@LoyShowdownApp, AppEntryPoint::class.java)
                    .matchReportQueueRepository()
                    .startAutoPoll()
            } catch (_: Exception) {
                // 轮询启动失败不阻断启动（日志由 Repository 内部记录）。
            }
            // ADR-048（波次 2 K-1/K-2）：运营埋点——启动信标 + 30s 轮询。
            // 与上两条同约定：任何失败都不得阻断启动；未同意隐私政策时事件只入本地队列不上报
            // （门禁在 Repository 内，由 SettingsViewModel 单点同步同意状态）。
            try {
                EntryPointAccessors.fromApplication(this@LoyShowdownApp, AppEntryPoint::class.java)
                    .eventTrackRepository()
                    .also { it.startAutoPoll(); it.onAppStart() }
            } catch (e: Exception) {
                Log.w("LoyShowdown", "埋点初始化失败（不阻断启动）: $e")
            }
            // ADR-129：启动拉取别名清单（公开端点，匿名亦可；补 WS 广播不持久化的冷启动缺口，
            // 对齐 Web `battlePatch.ts` 的启动 `loadPetAliases()`）。失败静默——别名是增强，
            // 离线时沿用 SharedPreferences 本地快照。索引变更经 PetAliasRepository.revision 通知搜索侧重算。
            try {
                val petAliasRepository = EntryPointAccessors.fromApplication(
                    this@LoyShowdownApp,
                    AppEntryPoint::class.java,
                ).petAliasRepository()
                // refresh() 内部已静默处理网络 / 解析异常（保留既有缓存），此处不再包一层，
                // 避免把协程取消（CancellationException）也吞掉。
                petAliasRepository.refresh()
            } catch (e: Exception) {
                Log.w("LoyShowdown", "别名清单启动拉取初始化失败（不阻断启动）: $e")
            }
            startupMark("onCreate 后台初始化完成", t0Ns)
        }
        startupMark("onCreate 结束（后台初始化已派发）", t0Ns)
    }

    /** 安装全局崩溃捕获（幂等）；依赖 Hilt 图，必须在 super.onCreate 之后访问。 */
    private fun installErrorReporting() {
        try {
            val entryPoint = EntryPointAccessors.fromApplication(this, AppEntryPoint::class.java)
            entryPoint.errorReportService().installCrashHandler()
        } catch (e: Exception) {
            // 崩溃上报初始化失败不阻断启动（日志记录，降级为无上报）。
            Log.w("LoyShowdown", "错误上报服务初始化失败: $e")
        }
    }
}
