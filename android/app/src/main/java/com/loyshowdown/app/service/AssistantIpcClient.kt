package com.loyshowdown.app.service

import android.content.ComponentName
import android.content.Context
import android.content.Intent
import android.content.ServiceConnection
import android.os.IBinder
import android.util.Log
import com.loyshowdown.assistant.IFloatingAssistantService

/**
 * 主 App 侧「悬浮助手」跨进程控制面客户端（ADR-007 §4.3 拉起链 + §4.1 AIDL）。
 *
 * 职责：
 * 1. 经显式 ComponentName 拉起助手（bindService(BIND_AUTO_CREATE)，骨架内包含 startService 拉起）；
 * 2. 绑定后取得 [IFloatingAssistantService]，调用 start / stop / isRunning / requestProjectionAuth /
 *    registerCallback / unregisterCallback；
 * 3. 装配并注册 [AssistantIpcCallback] 接收助手事件（v4 背压，见该类）。
 *
 * 当前实现效果（骨架落地，非完整链路）：
 * - [connect]：仅建立「构造 ComponentName → startService 拉起 → bindService 绑定」的最小链路，
 *   ServiceConnection 回调里保存 binder 引用；未做 token 获取 / 回调注册。
 * - [start]/[stop]/[isRunning]/[requestProjectionAuth]：为占位实现，把服务未绑定情况打日志并返回，
 *   真实 IPC 调用已注释标注（[TODO-P1]）。
 * - 事件订阅：外部可通过 [callback] 拿到 [AssistantIpcCallback] 实例读取最新状态快照。
 *
 * 线程安全：ServiceConnection 回调不保证在主线程，本类所有可变成员以 [synchronized] 保护，
 * 作为「单并发客户端」草稿使用（P1 阶段）。
 *
 * [TODO-P1] 完整拉起链：未安装助手兜底引导官网下载（AD-7）；token 从主 App DataStore 读取；
 *          注册/注销回调；绑定状态暴露给 UI；断线自动重连。
 *
 * ✅ 符合 L1-012（AIDL 集中跨进程接口）、L1-013（主 App 不直接接触识别 IO）、L2-017（非阻塞、线程安全）
 */
internal class AssistantIpcClient(context: Context) {

    companion object {
        private const val TAG = "AssistantIpcClient"

        /** 助手包名（ADR-007 AD-1） */
        const val ASSISTANT_PACKAGE = "com.loyshowdown.assistant"

        /** 助手绑定服务类全名，须与助手仓 AndroidManifest 声明的 service class 一致 */
        const val ASSISTANT_SERVICE_CLASS =
            "com.loyshowdown.assistant.ipc.FloatingAssistantBinderService"
    }

    private val appContext = context.applicationContext

    @Volatile
    private var bound = false

    @Volatile
    private var service: IFloatingAssistantService? = null

    private val callback = AssistantIpcCallback()

    private val connection = object : ServiceConnection {
        override fun onServiceConnected(name: ComponentName, binder: IBinder) {
            synchronized(this@AssistantIpcClient) {
                service = IFloatingAssistantService.Stub.asInterface(binder)
                bound = true
            }
            Log.d(TAG, "onServiceConnected: $name")
            // [TODO-P1] 连接成功后：读取 token → registerCallback(callback, token)
        }

        override fun onServiceDisconnected(name: ComponentName) {
            synchronized(this@AssistantIpcClient) {
                service = null
                bound = false
            }
            Log.w(TAG, "onServiceDisconnected: $name")
            // [TODO-P1] 主动重连 / 向 UI 标记"助手不可用"
        }
    }

    /** 主动拉起并绑定助手（§4.3：startService 拉起 + bindService(BIND_AUTO_CREATE)） */
    fun connect() {
        // [TODO-P1] 校验助手是否安装（packageManager.getPackageInfo）→ 未安装跳官网下载（AD-7）
        val serviceComponent = ComponentName(ASSISTANT_PACKAGE, ASSISTANT_SERVICE_CLASS)
        try {
            // 显式拉起：不依赖隐式 Intent 匹配，确保命中助手独立包
            appContext.startService(Intent().apply { component = serviceComponent })
        } catch (e: Exception) {
            Log.w(TAG, "startService failed: ${e.message}")
            // [TODO-P1] 捕获 ServiceNotFoundException / SecurityException → 引导到官网
        }
        val ok = appContext.bindService(
            Intent().apply { component = serviceComponent },
            connection,
            Context.BIND_AUTO_CREATE
        )
        Log.d(TAG, "connect() bindService ok=$ok")
    }

    /** 断开绑定（注销回调 + 解绑） */
    fun disconnect() {
        synchronized(this) {
            if (bound) {
                try {
                    appContext.unbindService(connection)
                } catch (_: IllegalArgumentException) {
                    // 已解绑，忽略
                }
            }
            bound = false
            service = null
        }
    }

    /** 启动悬浮助手。configJson：目标游戏包名 / 记录模式(manual|auto) / 自动记录开关 */
    fun start(configJson: String, pairingToken: String) {
        val srv = service
        if (srv == null) {
            Log.w(TAG, "start() service not bound")
            return
        }
        // [TODO-P1] 真实调用 val started = srv.start(configJson, pairingToken)
        Log.d(TAG, "start() skeleton: config=$configJson")
    }

    /** 停止悬浮助手 */
    fun stop(pairingToken: String) {
        val srv = service ?: return
        // [TODO-P1] srv.stop(pairingToken)
        Log.d(TAG, "stop() skeleton")
    }

    /** 是否运行中 */
    fun isRunning(pairingToken: String): Boolean {
        val srv = service ?: return false
        // [TODO-P1] return srv.isRunning(pairingToken)
        return false
    }

    /** 拉起助手自身的授权页（MediaProjection） */
    fun requestProjectionAuth(pairingToken: String) {
        val srv = service ?: return
        // [TODO-P1] srv.requestProjectionAuth(pairingToken)
        Log.d(TAG, "requestProjectionAuth() skeleton")
    }

    /** 暴露回调对象，供 ViewModel / UI 读取最新状态快照或订阅事件 */
    fun callback(): AssistantIpcCallback = callback
}
