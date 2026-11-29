package com.loyshowdown.feature.team.data

import android.util.Log
import com.google.gson.JsonObject
import com.loyshowdown.core.data.analytics.TrackEvents
import com.loyshowdown.core.data.repository.AuthRepository
import com.loyshowdown.core.data.repository.EventTrackRepository
import com.loyshowdown.core.data.repository.TeamSyncRepository
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.launch

/**
 * 队伍自动增量云同步（ADR-089 W4，2026-10-06 新增；Web 端镜像 =
 * web-app/src/service/teamAutoSync.ts，两端契约同源）。
 *
 * 保存/删除队伍后 fire-and-forget 触发：登录态下自动把脏记录与删除 uid 推上云端，
 * 消除「本地保存了但从未手动上传」的漏斗断点。
 *
 * 边界（ADR-089 §自动同步）：
 * - 未登录跳过（脏标记保留，登录后手动/下次自动触发自然补传）；
 * - 失败静默——[TeamSyncRepository.uploadIncremental] 仅在成功后清脏，
 *   失败脏标原样保留，下次保存/删除自然重试，无定时器、无重试风暴；
 * - 已知竞态（ADR-089 登记）：在飞期间新保存的队伍脏标可能被 clearAllDirty 误清
 *   （FFI 只有全量清脏，无按 id 清）；后果有界——该队伍下次变更会重新标脏，
 *   手动「全量上传」恒为完整收敛路径。
 *
 * 手动按钮路径不走本函数（TeamListViewModel.runSync* 保留原交互，
 * 埋点以 trigger=manual/auto 区分，度量自动同步上线效果）。
 */
fun autoSyncTeamsAfterLocalChange(
    scope: CoroutineScope,
    authRepository: AuthRepository,
    teamSyncRepository: TeamSyncRepository,
    eventTrackRepository: EventTrackRepository,
) {
    if (!authRepository.isLoggedIn()) return // 未登录：本地攒着，不产生失败埋点噪音
    scope.launch {
        try {
            // ADR-186：本地变更后走**完整同步**（先拉合并再推），而不是只推——
            // 只推会把别端刚改的版本当成本地旧值再盖回去（LWW 不收敛）。
            val result = teamSyncRepository.syncNow()
            eventTrackRepository.trackEvent(
                TrackEvents.TEAM_SYNC_UPLOAD,
                JsonObject().apply {
                    addProperty("mode", "incremental")
                    addProperty("team_count", result.pushed)
                    addProperty("trigger", "auto")
                    addProperty("ok", true)
                    addProperty("deleted_count", result.deletedRemote)
                },
            )
        } catch (e: Exception) {
            Log.w("TeamAutoSync", "自动增量同步失败（脏标记保留，下次自然重试）: ${e.message}")
            eventTrackRepository.trackEvent(
                TrackEvents.TEAM_SYNC_UPLOAD,
                JsonObject().apply {
                    addProperty("mode", "incremental")
                    addProperty("team_count", 0)
                    addProperty("trigger", "auto")
                    addProperty("ok", false)
                },
            )
        }
    }
}
