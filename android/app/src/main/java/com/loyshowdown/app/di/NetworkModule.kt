package com.loyshowdown.app.di

import com.loyshowdown.app.BuildConfig
import com.loyshowdown.core.data.analytics.ApiErrorTracker
import com.loyshowdown.core.data.api.*
import com.loyshowdown.core.data.constants.ServerConfig
import dagger.Module
import dagger.Provides
import dagger.hilt.InstallIn
import dagger.hilt.components.SingletonComponent
import okhttp3.OkHttpClient
import okhttp3.logging.HttpLoggingInterceptor
import retrofit2.Retrofit
import retrofit2.converter.gson.GsonConverterFactory
import java.util.concurrent.TimeUnit
import javax.inject.Qualifier
import javax.inject.Singleton

/**
 * 网络层依赖注入模块。
 *
 * 提供 OkHttpClient、Retrofit 单例及全部 Retrofit API 接口实例。
 * 超时时间与 Flutter 端 AuthApiClient 15s 对齐（ServerConfig.TIMEOUT_MS）。
 *
 * 客户端分两类（2026-10-17 APK 更新下载 OOM 闪退根修）：
 * - [provideOkHttpClient]（API 用）：带日志拦截器，但 **BODY 级仅 debug**——
 *   HttpLoggingInterceptor 在 BODY 级会 `source.request(Long.MAX_VALUE)` 把
 *   整个响应体缓冲进内存再打日志，release 下挂 227MB APK 下载会把 192MB 堆
 *   直接撑爆（实证 OOM 闪退、进度恒 0%）；且 release 打响应正文/令牌入 logcat
 *   属信息泄漏。Authorization 头一律脱敏。
 * - [provideDownloadOkHttpClient]（大文件下载用）：**无日志拦截器**、读超时放宽，
 *   供 AppUpdateManager 下载安装包（流式落盘，不整包入内存）。
 *
 * ✅ 符合 L1-007（配置集中管理）、L1-013（网络 IO 收敛）
 */
@Module
@InstallIn(SingletonComponent::class)
internal object NetworkModule {

    /** 下载专用客户端限定符（与 API 客户端同型 OkHttpClient，靠注解区分）。 */
    @Retention(AnnotationRetention.BINARY)
    @Qualifier
    annotation class DownloadClient

    @Provides
    @Singleton
    fun provideOkHttpClient(
        authRepository: javax.inject.Provider<com.loyshowdown.core.data.repository.AuthRepository>,
    ): OkHttpClient {
        val logging = HttpLoggingInterceptor().apply {
            level = if (BuildConfig.DEBUG) HttpLoggingInterceptor.Level.BODY
            else HttpLoggingInterceptor.Level.NONE
            redactHeader("Authorization")
        }
        return OkHttpClient.Builder()
            .connectTimeout(ServerConfig.TIMEOUT_MS, TimeUnit.MILLISECONDS)
            .readTimeout(ServerConfig.TIMEOUT_MS, TimeUnit.MILLISECONDS)
            .writeTimeout(ServerConfig.TIMEOUT_MS, TimeUnit.MILLISECONDS)
            // Authorization 头归一 + 401 自动刷新（2026-10-17 个人主页等鉴权页恒 401 根修）：
            // ① 社交族调用方直接传裸令牌，服务端只认 "Bearer " 前缀 ⇒ 恒 401；
            // ② access token 15 分钟过期后无刷新通道 ⇒ 刷一次后全线 401。
            // 两病同修在 client 层单点（对齐 Web ADR-Web-014 的 401 自动刷新拦截器）。
            .addInterceptor(AuthHeaderNormalizer())
            .authenticator(TokenAuthenticator(authRepository))
            // B13（ADR-203 D8）：api_error 埋点拦截器——只记 5xx 与网络层失败，
            // 60s 节流 + 首段路径 + 排除埋点自身（判定全在 ApiErrorTracker，拦截器零逻辑）。
            .addInterceptor { chain ->
                val request = chain.request()
                val startedAt = System.currentTimeMillis()
                try {
                    val response = chain.proceed(request)
                    if (response.code >= 500) {
                        ApiErrorTracker.report(
                            ApiErrorTracker.Input(
                                method = request.method,
                                urlPath = request.url.encodedPath,
                                status = response.code,
                                phase = ApiErrorTracker.PHASE_HTTP,
                                latencyMs = System.currentTimeMillis() - startedAt,
                            ),
                        )
                    }
                    response
                } catch (e: java.io.IOException) {
                    // 网络层失败（含超时）：无响应 status=0。埋点异常绝不再抛（业务优先）。
                    runCatching {
                        ApiErrorTracker.report(
                            ApiErrorTracker.Input(
                                method = request.method,
                                urlPath = request.url.encodedPath,
                                status = 0,
                                phase = if (e is java.net.SocketTimeoutException) {
                                    ApiErrorTracker.PHASE_TIMEOUT
                                } else {
                                    ApiErrorTracker.PHASE_NETWORK
                                },
                                latencyMs = System.currentTimeMillis() - startedAt,
                            ),
                        )
                    }
                    throw e
                }
            }
            .addInterceptor(logging)
            .build()
    }

    @Provides
    @Singleton
    @DownloadClient
    fun provideDownloadOkHttpClient(): OkHttpClient {
        // 大文件流式下载：无 BODY 日志（防整包入内存）、读超时放宽到 60s
        // （慢网络下相邻两次读间隔可能超过 API 口径的 15s）。
        return OkHttpClient.Builder()
            .connectTimeout(ServerConfig.TIMEOUT_MS, TimeUnit.MILLISECONDS)
            .readTimeout(60, TimeUnit.SECONDS)
            .writeTimeout(ServerConfig.TIMEOUT_MS, TimeUnit.MILLISECONDS)
            .build()
    }

    @Provides
    @Singleton
    fun provideRetrofit(client: OkHttpClient): Retrofit {
        return Retrofit.Builder()
            .baseUrl(ServerConfig.BASE_URL + "/")
            .client(client)
            .addConverterFactory(GsonConverterFactory.create())
            .build()
    }

    // ── Auth ──
    @Provides @Singleton
    fun provideAuthApi(retrofit: Retrofit): AuthApi = retrofit.create(AuthApi::class.java)

    // ── Teams ──
    @Provides @Singleton
    fun provideTeamApi(retrofit: Retrofit): TeamApi = retrofit.create(TeamApi::class.java)

    // ── Pet Builds ──
    @Provides @Singleton
    fun providePetBuildApi(retrofit: Retrofit): PetBuildApi = retrofit.create(PetBuildApi::class.java)

    // ── Social ──
    @Provides @Singleton
    fun provideSocialApi(retrofit: Retrofit): SocialApi = retrofit.create(SocialApi::class.java)

    // ── Trait Quiz（ADR-075 特性评级共创：/social/trait-quiz + /social/trait-ratings） ──
    @Provides @Singleton
    fun provideTraitQuizApi(retrofit: Retrofit): TraitQuizApi = retrofit.create(TraitQuizApi::class.java)
    @Provides @Singleton
    fun provideSkillFeedbackApi(retrofit: Retrofit): SkillFeedbackApi = retrofit.create(SkillFeedbackApi::class.java)

    // ── Articles ──
    @Provides @Singleton
    fun provideArticleApi(retrofit: Retrofit): ArticleApi = retrofit.create(ArticleApi::class.java)

    // ── Messages ──
    @Provides @Singleton
    fun provideMessageApi(retrofit: Retrofit): MessageApi = retrofit.create(MessageApi::class.java)

    // ── Leaderboard ──
    @Provides @Singleton
    fun provideLeaderboardApi(retrofit: Retrofit): LeaderboardApi = retrofit.create(LeaderboardApi::class.java)

    // ── Analytics ──
    @Provides @Singleton
    fun provideAnalyticsApi(retrofit: Retrofit): AnalyticsApi = retrofit.create(AnalyticsApi::class.java)

    // ── Announcements ──
    @Provides @Singleton
    fun provideAnnouncementApi(retrofit: Retrofit): AnnouncementApi = retrofit.create(AnnouncementApi::class.java)

    // ── Community Links（B10 · ADR-192 公开读）──
    @Provides @Singleton
    fun provideCommunityLinksApi(retrofit: Retrofit): CommunityLinksApi = retrofit.create(CommunityLinksApi::class.java)

    // ── Formation Templates ──
    @Provides @Singleton
    fun provideFormationTemplateApi(retrofit: Retrofit): FormationTemplateApi = retrofit.create(FormationTemplateApi::class.java)

    // ── Battle Upload ──
    @Provides @Singleton
    fun provideBattleUploadApi(retrofit: Retrofit): BattleUploadApi = retrofit.create(BattleUploadApi::class.java)

    // ── PVP 协议记录（ADR-246 D14：0x132c 结算 → pvp_frames 数据集）──
    @Provides @Singleton
    fun providePvpRecordApi(retrofit: Retrofit): PvpRecordApi = retrofit.create(PvpRecordApi::class.java)

    // ── 对局回放事实（ADR-333 P2：结算拍上报 replay_facts/v1；载荷 = FFI 单一实现产物）──
    @Provides @Singleton
    fun provideReplayFactsApi(retrofit: Retrofit): ReplayFactsApi = retrofit.create(ReplayFactsApi::class.java)

    // ── 天梯轻量同步（ADR-320 D10：ranked_ai 只计 self；不进统计池）──
    @Provides @Singleton
    fun provideLadderApi(retrofit: Retrofit): LadderApi = retrofit.create(LadderApi::class.java)

    // ── 全模式对局记录（ADR-296：本地 AI / 左右互搏 / 选秀 / 在线，个人记录通道）──
    @Provides @Singleton
    fun provideClientBattleRecordApi(retrofit: Retrofit): ClientBattleRecordApi =
        retrofit.create(ClientBattleRecordApi::class.java)

    // ── Client Error Report（A6 / ADR-002，匿名批量上报）──
    @Provides @Singleton
    fun provideErrorReportApi(retrofit: Retrofit): ErrorReportApi = retrofit.create(ErrorReportApi::class.java)

    // ── Bug Report ──
    @Provides @Singleton
    fun provideBugReportApi(retrofit: Retrofit): BugReportApi = retrofit.create(BugReportApi::class.java)

    /** ADR-295：精灵盒子云端中转（整份快照上传 / 跨设备读取）。 */
    @Provides
    @Singleton
    fun providePetBoxApi(retrofit: Retrofit): PetBoxApi = retrofit.create(PetBoxApi::class.java)

    // ── 自动诊断汇总（ADR-199 §4；JWT + Beta 闸）──
    @Provides @Singleton
    fun provideDiagnosticApi(retrofit: Retrofit): DiagnosticApi = retrofit.create(DiagnosticApi::class.java)

    // ── Feedback ──
    @Provides @Singleton
    fun provideFeedbackApi(retrofit: Retrofit): FeedbackApi = retrofit.create(FeedbackApi::class.java)

    // ── Merchant ──
    @Provides @Singleton
    fun provideMerchantApi(retrofit: Retrofit): MerchantApi = retrofit.create(MerchantApi::class.java)

    // ── Proposals ──
    @Provides @Singleton
    fun provideProposalApi(retrofit: Retrofit): ProposalApi = retrofit.create(ProposalApi::class.java)

    // ── Community Proposals（B4-6 社区提案，/proposals 域，与数据提案分叉）──
    @Provides @Singleton
    fun provideCommunityProposalApi(retrofit: Retrofit): CommunityProposalApi =
        retrofit.create(CommunityProposalApi::class.java)

    // ── Version Adjustments ──
    @Provides @Singleton
    fun provideVersionAdjustmentApi(retrofit: Retrofit): VersionAdjustmentApi = retrofit.create(VersionAdjustmentApi::class.java)

    // ── Match ──
    @Provides @Singleton
    fun provideMatchApi(retrofit: Retrofit): MatchApi = retrofit.create(MatchApi::class.java)

    // ── Online Match（联机对战：匹配/自建房间/挑战/上报，2026-08-24 新增） ──
    @Provides @Singleton
    fun provideOnlineMatchApi(retrofit: Retrofit): OnlineMatchApi = retrofit.create(OnlineMatchApi::class.java)

    // ── Draft（ADR-113 选秀反制人机模式：/feature/draft/generate + /match/report-draft） ──
    @Provides @Singleton
    fun provideDraftApi(retrofit: Retrofit): DraftApi = retrofit.create(DraftApi::class.java)

    // ── Server ──
    @Provides @Singleton
    fun provideServerApi(retrofit: Retrofit): ServerApi = retrofit.create(ServerApi::class.java)

    // ── Settings（隐私政策同意，ADR-027；/settings/privacy-consent） ──
    @Provides @Singleton
    fun provideSettingsApi(retrofit: Retrofit): SettingsApi = retrofit.create(SettingsApi::class.java)

    // ── Analytics Upload（ADR-027 对局数据上传；/analytics/upload + /analytics/turns） ──
    @Provides @Singleton
    fun provideAnalyticsUploadApi(retrofit: Retrofit): AnalyticsUploadApi = retrofit.create(AnalyticsUploadApi::class.java)

    // ── Mapping Report（阵容码自动修复上报） ──
    @Provides @Singleton
    fun provideMappingReportApi(retrofit: Retrofit): MappingReportApi = retrofit.create(MappingReportApi::class.java)

    // ── Pet Alias（ADR-129 精灵别名自优化闭环：/api/aliases + /api/alias + /api/search/miss） ──
    @Provides @Singleton
    fun providePetAliasApi(retrofit: Retrofit): PetAliasApi = retrofit.create(PetAliasApi::class.java)

    // ── Samples（ADR-028 样本管线：/api/config + /floating/samples） ──
    @Provides @Singleton
    fun provideSamplesApi(retrofit: Retrofit): SamplesApi = retrofit.create(SamplesApi::class.java)

    // ── 一键日志包（ADR-365；JWT + Beta 闸，multipart archive+meta）──
    @Provides @Singleton
    fun provideLogUploadApi(retrofit: Retrofit): LogUploadApi = retrofit.create(LogUploadApi::class.java)

    // ── Event Track（ADR-048 运营埋点：POST /update-events/batch，匿名或带 token 均可） ──
    @Provides @Singleton
    fun provideEventTrackApi(retrofit: Retrofit): EventTrackApi = retrofit.create(EventTrackApi::class.java)
}

/**
 * Authorization 头归一（2026-10-17 根修「个人主页等鉴权页恒 401」之一）。
 *
 * 社交族等调用方直接把**裸令牌**放进 `Authorization` 头（`getAccessTokenValue()` 产物），
 * 而服务端鉴权只认 `Bearer ` 前缀（实测：裸令牌 401 / Bearer 200）⇒ 此类页面从未打开过。
 * 在 client 层单点补前缀，覆盖全部现成与未来的裸令牌调用方。
 */
private class AuthHeaderNormalizer : okhttp3.Interceptor {
    override fun intercept(chain: okhttp3.Interceptor.Chain): okhttp3.Response {
        val req = chain.request()
        val auth = req.header("Authorization")
        val normalized = if (auth != null && !auth.startsWith("Bearer ", ignoreCase = true)) {
            req.newBuilder().header("Authorization", "Bearer $auth").build()
        } else {
            req
        }
        // Android 客户端统一声明运行端（ADR-438 D4 保留：服务端 battle_truth / pvp_records
        // 经 `platform_from_headers` 消费平台字段，属数据归属语义、非 beta entitlement；
        // 服务端把该函数迁出 beta_gate.rs 后重新评估此头）。
        val withPlatform = if (normalized.header("X-Client-Platform") == null) {
            normalized.newBuilder().header("X-Client-Platform", "android").build()
        } else {
            normalized
        }
        return chain.proceed(withPlatform)
    }
}

/**
 * 401 自动刷新重试（对齐 Web ADR-Web-014）。access token 15 分钟过期后，
 * 首个鉴权请求 401 → 刷新令牌 → 带新令牌重放一次（`priorResponse` 守卫防循环）。
 */
private class TokenAuthenticator(
    private val authRepository: javax.inject.Provider<com.loyshowdown.core.data.repository.AuthRepository>,
) : okhttp3.Authenticator {
    override fun authenticate(route: okhttp3.Route?, response: okhttp3.Response): okhttp3.Request? {
        if (response.priorResponse != null) return null
        if (response.request.header("Authorization") == null) return null
        val fresh = authRepository.get().refreshBlockingForAuth() ?: return null
        return response.request.newBuilder().header("Authorization", "Bearer $fresh").build()
    }
}