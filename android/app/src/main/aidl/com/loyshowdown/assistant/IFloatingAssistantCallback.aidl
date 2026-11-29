// 悬浮战斗助手事件回调 AIDL（ADR-007 §4.1）。
// 由主 App（com.loyshowdown.app）实现并暴露，助手 App 调用。全部 oneway（防跨进程死锁）。
// 本文件与 loy-assistant 私有仓中的同名 AIDL 保持一致（包名 + 方法签名完全一致），
// 保证两端生成的 Binder 类互通：主 App 端实现该 Stub 后传给助手，助手经 callback 驱动主 App 消费。
// v4 背压策略：主 App 侧维护回调队列上限 16，溢出对 onStatusChanged / onBattleStateChanged
// 丢弃旧快照保留最新（状态类消息幂等可丢）；onBattleRecorded / onError 不丢弃（持久化到本地待处理队列，异步消费）。
package com.loyshowdown.assistant;

interface IFloatingAssistantCallback {
    oneway void onStatusChanged(String status);        // running / stopped / needs_auth ...
    oneway void onBattleStateChanged(String stateJson);// 对局阶段 / 双方阵容 / HP / 事件流快照
    oneway void onBattleRecorded(String recordJson);   // 对局结束 → 主 App 落库
    oneway void onError(int code, String message);
}
