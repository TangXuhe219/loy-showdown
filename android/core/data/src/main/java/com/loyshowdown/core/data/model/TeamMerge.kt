package com.loyshowdown.core.data.model

/**
 * 队伍跨端同步的**纯决策函数**（ADR-186）。
 *
 * 单一职责：给定「本地副本 + 云端令牌 + 上次同步水位」，决定这一队该怎么处理。
 * 抽成纯函数的原因：合并语义是跨端一致契约（Android / Web / Windows 同规则），
 * 必须能被单测锁死——旧实现把判断散在 IO 流程里，改一处就漂。
 *
 * 版本令牌统一用 **epoch 毫秒**：
 * - 云端令牌 = spec.`updated_at_ms`（客户端修改时间），缺失回落服务端 `updated_at`；
 * - 本地令牌 = `Team.updatedAt * 1000`（本地列是秒）。
 *
 * 水位（watermark）：
 * - [lastSyncLocalMs] = 上次成功同步时的本机时钟（判「本地自上次同步后是否改过」，
 *   本机时钟自洽，不与服务端时钟混比）；
 * - [lastSyncRemoteMs] = 上次同步见过的最大远端令牌（判「云端是否变过」）。
 */
object TeamMerge {

    /** 一队的处理动作。 */
    enum class Action {
        /** 云端有、本地无 ⇒ 导入本地。 */
        IMPORT,

        /** 云端自上次同步后变过且不落后于本地 ⇒ 云端覆盖本地。 */
        TAKE_REMOTE,

        /** 双方都变过、本地更新 ⇒ 保留本地（随后上传）。 */
        KEEP_LOCAL,

        /** 云端无、本地有且本地自上次同步后未动过 ⇒ 跟随云端删除（不记删除上报）。 */
        DELETE_LOCAL,

        /** 云端无、本地有但本地新改过/从未同步 ⇒ 上传本地。 */
        PUSH_LOCAL,

        /** 无需动作。 */
        NONE,
    }

    /**
     * 决策入口。
     *
     * @param hasLocal 本地是否存在该队
     * @param remoteToken 云端版本令牌（毫秒；0 = 未知）
     * @param localUpdatedAtSec 本地最后修改时间（Unix 秒；0 = 未知）
     * @param isDirty 本地是否待上传
     * @param lastSyncLocalMs 上次同步时的本机时钟（0 = 从未成功同步）
     * @param lastSyncRemoteMs 上次同步见过的最大的远端令牌（0 = 从未成功同步）
     */
    fun decide(
        hasLocal: Boolean,
        remoteToken: Long,
        localUpdatedAtSec: Long,
        isDirty: Boolean,
        lastSyncLocalMs: Long,
        lastSyncRemoteMs: Long,
    ): Action {
        if (!hasLocal) return Action.IMPORT
        val localToken = localUpdatedAtSec * 1000
        val remoteChanged = lastSyncRemoteMs <= 0L || remoteToken > lastSyncRemoteMs
        if (!remoteChanged) return Action.NONE // 云端没变：本地脏标记由上传阶段处理
        val localChanged = isDirty || (lastSyncLocalMs > 0L && localToken > lastSyncLocalMs)
        // 双方都改过：最新修改胜；只有云端变过：取云端。
        return if (localChanged && localToken > remoteToken) {
            Action.KEEP_LOCAL
        } else {
            Action.TAKE_REMOTE
        }
    }

    /**
     * 云端**已不存在**该队时的决策（删除传播）。
     *
     * @param hasLocal 本地是否还有该队
     * @param localUpdatedAtSec 本地最后修改时间（秒）
     * @param isDirty 本地是否待上传
     * @param lastSyncLocalMs 上次同步时的本机时钟（0 = 从未成功同步 ⇒ 不判删除）
     */
    fun decideMissingRemote(
        hasLocal: Boolean,
        localUpdatedAtSec: Long,
        isDirty: Boolean,
        lastSyncLocalMs: Long,
    ): Action {
        if (!hasLocal) return Action.NONE
        if (lastSyncLocalMs <= 0L) return Action.NONE // 从未成功同步：不知道云端是否曾存在
        val untouched = !isDirty && localUpdatedAtSec * 1000 <= lastSyncLocalMs
        return if (untouched) Action.DELETE_LOCAL else Action.PUSH_LOCAL
    }
}
