package com.loyshowdown.app.di

import com.loyshowdown.app.service.SampleContributor
import com.loyshowdown.core.data.repository.DiagnosticReportRepository
import com.loyshowdown.core.data.repository.PlayerIdentityObserver
import com.loyshowdown.core.data.repository.PvpRecordUploader
import com.loyshowdown.core.data.repository.ReplayFactsUploader
import com.loyshowdown.feature.battleui.contract.RecognitionServiceContract
import dagger.hilt.EntryPoint
import dagger.hilt.InstallIn
import dagger.hilt.components.SingletonComponent

/**
 * 协议采集服务的 DI 入口（ADR-188 P0 修复）。
 *
 * `ProtocolCaptureVpnService` 是系统 VpnService（非 Hilt 创建），但首发头像采集需要
 * 复用 [RecognitionServiceContract] 的视觉管线（tier 门禁 + crop 语义单一实现）与
 * [SampleContributor] 的上传门禁；经 EntryPoint 取用，避免在 Service 内 new 依赖链。
 */
@EntryPoint
@InstallIn(SingletonComponent::class)
interface ProtocolCaptureEntryPoint {
    /** 样本贡献器（头像真值开关/上传门禁同源）。 */
    fun sampleContributor(): SampleContributor

    /** 阵容识别服务（首发 12 头像 crop + tier 判定）。 */
    fun recognitionService(): RecognitionServiceContract

    /** 自动诊断汇总上报（ADR-199 §4；归一化事实 → 服务端聚合）。 */
    fun diagnosticReporter(): DiagnosticReportRepository

    /** ADR-246 D14：0x132c 结算记录 → `pvp-battle-records`（pvp_frames 数据集供给）。 */
    fun pvpRecordUploader(): PvpRecordUploader

    /** ADR-333 P2：结算拍上报 `replay_facts/v1`（载荷 = FFI `buildReplayFactsJson` 产物）。 */
    fun replayFactsUploader(): ReplayFactsUploader

    /** ADR-333 P1：协议 `0x0102` 档案 → `player-identity/observe`（无感身份观测）。 */
    fun playerIdentityObserver(): PlayerIdentityObserver
}
