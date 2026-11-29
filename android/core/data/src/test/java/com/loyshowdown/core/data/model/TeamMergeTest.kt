package com.loyshowdown.core.data.model

import org.junit.Assert.assertEquals
import org.junit.Test

/**
 * ADR-186 队伍跨端同步决策单测（纯函数，无 IO）。
 *
 * 锁死的语义（三端一致）：
 * - 云端新 ⇒ 取云端；本地新 ⇒ 保留本地并上传；
 * - 只有云端变 ⇒ 取云端（即便本地脏是历史残留）；
 * - 云端消失且本地自上次同步后没动过 ⇒ 跟随删除（防「删了又回来」）；
 * - 云端消失但本地新改过 ⇒ 保留并上传（不误删用户数据）。
 */
class TeamMergeTest {

    private val t0 = 1_000_000L
    private val minute = 60_000L

    @Test
    fun `cloud only imports`() {
        assertEquals(
            TeamMerge.Action.IMPORT,
            TeamMerge.decide(
                hasLocal = false, remoteToken = t0, localUpdatedAtSec = 0,
                isDirty = false, lastSyncLocalMs = 0, lastSyncRemoteMs = 0,
            ),
        )
    }

    @Test
    fun `cloud changed after last sync takes remote`() {
        // 上次同步见到 t0；云端现在 t0+5min；本地自上次同步未改（不脏、时间早于水位）
        assertEquals(
            TeamMerge.Action.TAKE_REMOTE,
            TeamMerge.decide(
                hasLocal = true, remoteToken = t0 + 5 * minute,
                localUpdatedAtSec = (t0 + minute) / 1000,
                isDirty = false, lastSyncLocalMs = t0 + minute, lastSyncRemoteMs = t0,
            ),
        )
    }

    @Test
    fun `both changed and local newer keeps local`() {
        assertEquals(
            TeamMerge.Action.KEEP_LOCAL,
            TeamMerge.decide(
                hasLocal = true, remoteToken = t0 + 2 * minute,
                localUpdatedAtSec = (t0 + 6 * minute) / 1000,
                isDirty = true, lastSyncLocalMs = t0, lastSyncRemoteMs = t0,
            ),
        )
    }

    @Test
    fun `both changed and cloud newer takes remote`() {
        assertEquals(
            TeamMerge.Action.TAKE_REMOTE,
            TeamMerge.decide(
                hasLocal = true, remoteToken = t0 + 9 * minute,
                localUpdatedAtSec = (t0 + 3 * minute) / 1000,
                isDirty = true, lastSyncLocalMs = t0, lastSyncRemoteMs = t0,
            ),
        )
    }

    @Test
    fun `cloud unchanged leaves local dirty for push`() {
        // 云端令牌未超过水位 ⇒ 不覆盖本地（本地上传阶段处理）
        assertEquals(
            TeamMerge.Action.NONE,
            TeamMerge.decide(
                hasLocal = true, remoteToken = t0,
                localUpdatedAtSec = (t0 + 3 * minute) / 1000,
                isDirty = true, lastSyncLocalMs = t0, lastSyncRemoteMs = t0,
            ),
        )
    }

    @Test
    fun `missing remote deletes untouched local`() {
        assertEquals(
            TeamMerge.Action.DELETE_LOCAL,
            TeamMerge.decideMissingRemote(
                hasLocal = true, localUpdatedAtSec = (t0 - minute) / 1000,
                isDirty = false, lastSyncLocalMs = t0,
            ),
        )
    }

    @Test
    fun `missing remote keeps locally edited team`() {
        assertEquals(
            TeamMerge.Action.PUSH_LOCAL,
            TeamMerge.decideMissingRemote(
                hasLocal = true, localUpdatedAtSec = (t0 + minute) / 1000,
                isDirty = true, lastSyncLocalMs = t0,
            ),
        )
    }

    @Test
    fun `missing remote never deletes before first successful sync`() {
        assertEquals(
            TeamMerge.Action.NONE,
            TeamMerge.decideMissingRemote(
                hasLocal = true, localUpdatedAtSec = (t0 - minute) / 1000,
                isDirty = false, lastSyncLocalMs = 0,
            ),
        )
    }
}
