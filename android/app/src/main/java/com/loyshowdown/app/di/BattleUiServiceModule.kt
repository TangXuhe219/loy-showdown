package com.loyshowdown.app.di

import com.loyshowdown.app.service.AcceptChallengeSettingsImpl
import com.loyshowdown.app.service.BattleBannerParser
import com.loyshowdown.app.service.BattleRecordSaverImpl
import com.loyshowdown.app.service.FloatingAssistantCoinImpl
import com.loyshowdown.app.service.FloatingBattleSession
import com.loyshowdown.app.service.TeamMatchContractImpl
import com.loyshowdown.app.service.OcrService
import com.loyshowdown.app.service.OnlineBattleWsClient
import com.loyshowdown.app.service.RealtimeNotifier
import com.loyshowdown.app.service.RecognitionService
import com.loyshowdown.app.service.RegionConfigLoader
import com.loyshowdown.app.service.SampleContributor
import com.loyshowdown.app.service.SceneVoter
import com.loyshowdown.app.service.ScreenshotServiceBridge
import com.loyshowdown.feature.battleui.contract.AcceptChallengeSettings
import com.loyshowdown.feature.battleui.contract.BattleBannerParserContract
import com.loyshowdown.feature.battleui.contract.BattleRecordSaverContract
import com.loyshowdown.feature.battleui.contract.FloatingAssistantCoinContract
import com.loyshowdown.feature.battleui.contract.TeamMatchContract
import com.loyshowdown.feature.battleui.contract.FloatingBattleSessionContract
import com.loyshowdown.core.data.service.MessageRealtimeBridge
import com.loyshowdown.core.data.service.OcrServiceContract
import com.loyshowdown.feature.battleui.contract.OnlineBattleWsClientContract
import com.loyshowdown.feature.battleui.contract.RealtimeNotifierContract
import com.loyshowdown.feature.battleui.contract.RecognitionServiceContract
import com.loyshowdown.feature.battleui.contract.RegionConfigLoaderContract
import com.loyshowdown.feature.battleui.contract.SampleContributorContract
import com.loyshowdown.feature.battleui.contract.SceneVoterContract
import com.loyshowdown.feature.battleui.contract.ScreenshotServiceContract
import dagger.Binds
import dagger.Module
import dagger.hilt.InstallIn
import dagger.hilt.components.SingletonComponent

/**
 * 悬浮助手服务契约绑定模块（ADR-007 · P0a 收口）——app 壳服务实现 → battle-ui 契约接口。
 *
 * 说明：
 * - [ScreenshotServiceContract] 不直接绑 [com.loyshowdown.app.service.ScreenshotService]
 *   （其为系统创建的 Service 实例，不经 Dagger），改绑 [ScreenshotServiceBridge]，
 *   由持有真实 Service 的宿主（MainActivity 等）调用 `attach(service)` 挂载；
 * - [SceneVoter] 为泛型类，按契约消费侧（sceneType 投票）绑定 `SceneVoter<String>`。
 * - P0a 新增：[FloatingAssistantCoinContract]、[BattleRecordSaverContract] 绑定
 *   （消除 LineupRecognitionVM / FloatingBattleSession 对 core:data 的直接依赖）。
 *
 * ✅ 符合 L1-012（FFI/WASM 外跨模块边界经契约收敛）、L2-017（非阻塞）
 */
@Module
@InstallIn(SingletonComponent::class)
abstract class BattleUiServiceModule {

    @Binds
    abstract fun bindOnlineBattleWsClient(impl: OnlineBattleWsClient): OnlineBattleWsClientContract

    @Binds
    abstract fun bindMessageRealtimeBridge(impl: OnlineBattleWsClient): MessageRealtimeBridge

    @Binds
    abstract fun bindRealtimeNotifier(impl: RealtimeNotifier): RealtimeNotifierContract

    @Binds
    abstract fun bindSampleContributor(impl: SampleContributor): SampleContributorContract

    @Binds
    abstract fun bindOcrService(impl: OcrService): OcrServiceContract

    @Binds
    abstract fun bindRecognitionService(impl: RecognitionService): RecognitionServiceContract

    @Binds
    abstract fun bindScreenshotService(impl: ScreenshotServiceBridge): ScreenshotServiceContract

    @Binds
    abstract fun bindRegionConfigLoader(impl: RegionConfigLoader): RegionConfigLoaderContract

    @Binds
    abstract fun bindSceneVoter(impl: SceneVoter<String>): SceneVoterContract<String>

    @Binds
    abstract fun bindBattleBannerParser(impl: BattleBannerParser): BattleBannerParserContract

    @Binds
    abstract fun bindFloatingBattleSession(impl: FloatingBattleSession): FloatingBattleSessionContract

    @Binds
    abstract fun bindAcceptChallengeSettings(impl: AcceptChallengeSettingsImpl): AcceptChallengeSettings

    // ── P0a 新增：消除 feature:battle-ui 对 core:data 的直接依赖 ──

    @Binds
    abstract fun bindFloatingAssistantCoin(impl: FloatingAssistantCoinImpl): FloatingAssistantCoinContract

    @Binds
    abstract fun bindBattleRecordSaver(impl: BattleRecordSaverImpl): BattleRecordSaverContract

    @Binds
    abstract fun bindTeamMatch(impl: TeamMatchContractImpl): TeamMatchContract
}
