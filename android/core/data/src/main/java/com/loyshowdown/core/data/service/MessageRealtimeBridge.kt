package com.loyshowdown.core.data.service

import com.loyshowdown.core.data.model.online.OnlineServerMessage
import kotlinx.coroutines.flow.SharedFlow

/**
 * 实时在场消息桥接契约（跨模块共享，P3-5 2026-09-01）。
 *
 * 由 **app 壳** 提供实现（委托 `com.loyshowdown.app.service.OnlineBattleWsClient` 的
 * presenceMessages 流），供 :feature:message 的 MessageViewModel 消费——仅暴露
 * [presenceMessages]（在场连接实时消息），隔离 app 壳 WS 客户端与 feature 模块
 * （L1-012 跨模块边界经契约收敛；feature 不感知 app 壳）。
 *
 * 与 battle-ui 的 [com.loyshowdown.feature.battleui.contract.OnlineBattleWsClientContract]
 * 职责不同：后者是完整 WS 客户端契约（连接/战斗消息/心跳），本契约只是 message 域
 * 需要的「在场消息只读流」最小面（窄契约，避免 message → battle-ui 跨 feature 依赖）。
 *
 * ✅ 符合 L1-016（窄契约收敛）、L2-018（复用既有契约模式）
 */
interface MessageRealtimeBridge {

    /** 在场连接实时消息流（evt_new_message 等）。 */
    val presenceMessages: SharedFlow<OnlineServerMessage>
}
