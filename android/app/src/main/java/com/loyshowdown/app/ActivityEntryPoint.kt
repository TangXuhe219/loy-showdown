package com.loyshowdown.app

import com.loyshowdown.app.service.SampleContributor
import com.loyshowdown.core.data.repository.AuthRepository
import com.loyshowdown.core.data.repository.EventTrackRepository
import com.loyshowdown.core.data.repository.SocialRepository
import com.loyshowdown.feature.battleui.contract.RecognitionServiceContract
import dagger.hilt.EntryPoint
import dagger.hilt.InstallIn
import dagger.hilt.components.SingletonComponent

/**
 * 应用级依赖入口（Hilt `SingletonComponent`）。
 *
 * ## 为什么从 MainActivity 里搬出来（ADR-298 批次收尾 / 模块抽离前置）
 *
 * 原先它是 `MainActivity` 的**嵌套 internal 接口**（`MainActivity.ActivityEntryPoint`）。
 * 会话侧的 `BattleSessionState`（`overlay` 包）也要取同一批仓库，于是只能写
 * `MainActivity.ActivityEntryPoint` —— 这等于让「会话层」反向依赖「Activity 壳」，
 * 是模块抽离时最先撞到的环：任何要移出 `:app` 的代码都会把 MainActivity 一起拖出去。
 *
 * 现在它是 `com.loyshowdown.app` 包内的顶层接口：
 * - MainActivity（同包）里 25 处引用**无需改动**；
 * - `BattleSessionState` 改为引用本类型，不再提及 MainActivity；
 * - 后续把会话/采集代码迁入独立 Gradle 模块时，本接口可整体迁往 `:core:di`，
 *   依赖方向保持 `feature → core`（ADR-009），不会形成回环。
 *
 * ## 取用纪律
 *
 * - 必须用 [dagger.hilt.android.EntryPointAccessors.fromApplication]（装在
 *   `SingletonComponent`）；误用 `fromActivity` 会 ClassCastException 闪退
 *   （2026-08-26 实机事故）。
 * - 只暴露**仓储/服务契约**，不暴露 Activity、View、Context 持有物——
 *   否则又会把 UI 生命周期带回会话层（ADR-298 批1 的根因）。
 */
@EntryPoint
@InstallIn(SingletonComponent::class)
internal interface ActivityEntryPoint {
    fun sampleContributor(): SampleContributor

    /** 截屏契约（MediaProjection；段位徽章取图用，2026-11-03）。 */
    fun screenshotService(): com.loyshowdown.feature.battleui.contract.ScreenshotServiceContract

    /** 远端识别模板热更消费端（ADR-013 S1-1）。 */
    fun remoteTemplateUpdater(): com.loyshowdown.app.service.RemoteTemplateUpdater

    /** 图鉴种子数据包热更消费端（ADR-116 第三段 · P1-4）。 */
    fun dataPackageUpdater(): com.loyshowdown.app.service.DataPackageUpdater

    /** wiki 培养参考单文件热更消费端（ADR-207）。 */
    fun trainingReferenceUpdater(): com.loyshowdown.app.service.TrainingReferenceUpdater

    fun authRepository(): AuthRepository
    fun socialRepository(): SocialRepository
    fun petRepository(): com.loyshowdown.core.data.repository.PetRepository

    /** ADR-206 D7：敌方技能携带率（本服真实数据第一级）。 */
    fun analyticsRepository(): com.loyshowdown.core.data.repository.AnalyticsRepository
    fun formationTemplateApi(): com.loyshowdown.core.data.api.FormationTemplateApi

    /** 已保存队伍仓库（2026-08-27 我方出战队伍数据源打通）。 */
    fun teamRepository(): com.loyshowdown.core.data.repository.TeamRepository

    /** 队伍自动同步（ADR-186：启动/回到前台/阵容库为空时拉云端合并）。 */
    fun teamSyncRepository(): com.loyshowdown.core.data.repository.TeamSyncRepository

    /** 精灵配置自动同步（ADR-186 v1.1：与队伍同模式的拉取合并）。 */
    fun petBuildSyncRepository(): com.loyshowdown.core.data.repository.PetBuildSyncRepository

    /** 悬浮球控制器单例（2026-08-27：设置页停止按钮回调接管）。 */
    fun floatingBallController(): com.loyshowdown.app.service.FloatingBallControllerImpl

    /** 当前出战队伍 ID 存储（ShowdownHub selectTeam 写入，全局桥接点）。 */
    fun selectedTeamStore(): com.loyshowdown.core.data.SelectedTeamStore

    /** 标定区域加载器（B 批：纠正帧样本取档位 key 与「本次实际生效标定」，单一来源）。 */
    fun regionConfigLoader(): com.loyshowdown.feature.battleui.contract.RegionConfigLoaderContract

    /** 阵容识别服务（悬浮助手 §5.3：本局候选白名单下传通道）。 */
    fun recognitionService(): RecognitionServiceContract

    /** ADR-048 F-5：运营埋点（悬浮助手域事件埋点）。 */
    fun eventTrackRepository(): EventTrackRepository
}
