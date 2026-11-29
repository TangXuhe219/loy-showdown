package com.loyshowdown.app.service

import android.os.RemoteException
import android.util.Log
import com.loyshowdown.assistant.IFloatingAssistantCallback
import java.util.concurrent.LinkedBlockingDeque
import java.util.concurrent.atomic.AtomicReference

/**
 * 助手事件回调实现（ADR-007 §4.1 的 IFloatingAssistantCallback.Stub）。
 *
 * 由主 App 实现并注册到助手 App，助手经 Binder oneway 驱动本回调。
 * 包名/方法签名与 loy-assistant 私有仓中的同名 AIDL 完全一致，保证两端 Binder 类互通。
 *
 * v4 背压策略落地（本文件为骨架，注释说明当前实际实现效果）：
 * - onStatusChanged / onBattleStateChanged：状态类消息，幂等可丢。
 *   当前实现用 AtomicReference 仅保留「最新一份快照」（旧值被覆盖），容量恒为 O(1)，
 *   不会随事件流增长；配合外部定时读 [currentStatus] / [currentBattleState] 消费"当前状态"。
 * - onBattleRecorded / onError：不可丢。写入有界队列（[MAX_PENDING]），由外部异步消费者
 *   调用 [takePending] 取出并持久化；队列满时丢弃最旧一条作为兜底。
 *
 * 线程安全：oneway 回调运行在系统 Binder 线程池，本类所有可变成员均为原子 / 并发容器，
 * 无普通可变字段。主线程 / Binder 线程可安全并发访问。
 *
 * [TODO-P1] onBattleRecorded 的持久化消费链路（本地待处理队列 + 异步落库 Room / DataStore）。
 * [TODO-P1] 提供一个定时器 / 流式读接口，把最新状态快照路由到 UI（ViewModel / Compose)。
 *
 * ✅ 符合 L1-012（AIDL 集中跨进程接口）、L2-017（非阻塞、线程安全）
 */
internal class AssistantIpcCallback : IFloatingAssistantCallback.Stub() {

    companion object {
        private const val TAG = "AssistantIpcCallback"

        /** 不可丢消息（record / error）的有界上限，满则丢弃最旧一条 */
        private const val MAX_PENDING = 100
    }

    /** 最新状态快照（running / stopped / needs_auth …），被覆盖保留最新 */
    private val latestStatus = AtomicReference<String?>(null)

    /** 最新对局状态快照（stateJson），被覆盖保留最新 */
    private val latestBattleState = AtomicReference<String?>(null)

    /** 不可丢消息 FIFO 队列（record / error），供外部异步消费 */
    private val pendingQueue = LinkedBlockingDeque<String>()

    override fun onStatusChanged(status: String) {
        latestStatus.set(status)
        Log.d(TAG, "onStatusChanged: $status")
    }

    override fun onBattleStateChanged(stateJson: String) {
        latestBattleState.set(stateJson)
        // [TODO-P1] 对局快照可裁剪到必要字段，降低跨进程带宽
        Log.d(TAG, "onBattleStateChanged: ${stateJson.length} chars")
    }

    override fun onBattleRecorded(recordJson: String) {
        enqueuePending(recordJson)
        Log.d(TAG, "onBattleRecorded queued: ${recordJson.length} chars")
    }

    override fun onError(code: Int, message: String) {
        enqueuePending("{\"error_code\":$code,\"message\":${escape(message)}}")
        Log.e(TAG, "onError($code): $message")
    }

    /** 写入不可丢队列；满则丢弃最旧一条，保证队列恒有空间（兜底，不计业务丢失） */
    private fun enqueuePending(item: String) {
        while (pendingQueue.size >= MAX_PENDING) {
            pendingQueue.pollFirst()
        }
        pendingQueue.offerLast(item)
    }

    /** 取出一条待持久化消息；队列空返回 null。由外部异步消费者调用 */
    fun takePending(): String? = pendingQueue.pollFirst()

    /** 读取最新状态快照（幂等，可重复读） */
    fun currentStatus(): String? = latestStatus.get()

    /** 读取最新对局状态快照（幂等，可重复读） */
    fun currentBattleState(): String? = latestBattleState.get()

    /** 迷你 JSON 字符串转义，避免 error message 中的引号破坏 JSON */
    private fun escape(s: String): String =
        s.replace("\\", "\\\\").replace("\"", "\\\"").replace("\n", "\\n")
}
