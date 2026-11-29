package com.loyshowdown.core.data.api

import com.google.gson.Gson
import org.junit.Test
import retrofit2.Retrofit
import retrofit2.converter.gson.GsonConverterFactory

/**
 * Retrofit 接口方法校验回归闸（2026-10-18「每日卡片技能分校准提交失败」根修）。
 *
 * 实际实现效果：用 `validateEagerly(true)` 在 `create()` 时强制解析 [API_INTERFACES]
 * 里每个接口的全部方法。任何方法出现「类型变量或通配符」型参数都会抛
 * `IllegalArgumentException: Parameter type must not include a type variable or wildcard`，
 * 本测试即失败。
 *
 * 为什么需要它（根因）：Kotlin 的 `Map<K, out V>` 会把 `Map<String, Any>` /
 * `Map<String, Any?>` 编译成 Java `Map<String, ?>`，Retrofit 对通配符型 @Body 参数
 * 在方法解析期直接抛 IllegalArgumentException——**请求根本发不出去**。该缺陷
 * 编译期完全不可见，只在运行期首次调用该方法时爆炸（ADR-115 Android 提交链路即此）。
 * 修复方式 = @Body 的值类型加 `@JvmSuppressWildcards`（SocialApi / MessageApi /
 * AuthApi.register / SkillFeedbackApi.submit 已加）。
 *
 * 维护约定：新增 Api 接口时把它加进 [API_INTERFACES]（漏加 = 该接口不受闸保护）。
 */
class RetrofitApiContractTest {

    @Test
    fun allApiInterfacesDeclareResolvableParams() {
        val retrofit = Retrofit.Builder()
            .baseUrl("https://example.invalid/")
            .validateEagerly(true)
            .addConverterFactory(GsonConverterFactory.create(Gson()))
            .build()
        for (api in API_INTERFACES) {
            // 解析失败会抛 IllegalArgumentException（含接口名与方法名），直接失败本测试。
            retrofit.create(api)
        }
    }

    private companion object {
        /** core/data 全部 Retrofit 接口（新增接口必须追加）。 */
        val API_INTERFACES: List<Class<*>> = listOf(
            AnalyticsApi::class.java,
            AnalyticsUploadApi::class.java,
            AnnouncementApi::class.java,
            ArticleApi::class.java,
            AuthApi::class.java,
            BattleUploadApi::class.java,
            BugReportApi::class.java,
            DraftApi::class.java,
            ErrorReportApi::class.java,
            EventTrackApi::class.java,
            FeedbackApi::class.java,
            FormationTemplateApi::class.java,
            LeaderboardApi::class.java,
            MappingReportApi::class.java,
            MatchApi::class.java,
            MerchantApi::class.java,
            MessageApi::class.java,
            OnlineMatchApi::class.java,
            PetAliasApi::class.java,
            PetBuildApi::class.java,
            ProposalApi::class.java,
            SamplesApi::class.java,
            ServerApi::class.java,
            SettingsApi::class.java,
            SkillFeedbackApi::class.java,
            SocialApi::class.java,
            TeamApi::class.java,
            TraitQuizApi::class.java,
            VersionAdjustmentApi::class.java,
        )
    }
}
