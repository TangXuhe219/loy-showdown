// 悬浮战斗助手控制面 AIDL（ADR-007 §4.1）。
// 由助手 App（com.loyshowdown.assistant）暴露，主 App（com.loyshowdown.app）绑定调用。
// 本文件与 loy-assistant 私有仓中的同名 AIDL 保持一致（包名 + 方法签名完全一致），
// 保证两端生成的 Binder 类互通：主 App 端 bindService 后可用 IFloatingAssistantService.Stub.asInterface(remoteBinder)。
// 版本化约束（对齐 L1-012）：接口只增不改；新增数据一律新增方法或 JSON 内带默认值字段。
package com.loyshowdown.assistant;

import com.loyshowdown.assistant.IFloatingAssistantCallback;

interface IFloatingAssistantService {
    // 启动悬浮助手；configJson：目标游戏包名 / 记录模式(manual|auto) / 自动记录开关
    boolean start(String configJson, String pairingToken);
    void stop(String pairingToken);
    boolean isRunning(String pairingToken);
    void requestProjectionAuth(String pairingToken);          // 拉起助手自己的授权 Activity
    void registerCallback(IFloatingAssistantCallback cb, String pairingToken);
    void unregisterCallback(IFloatingAssistantCallback cb, String pairingToken);
}
