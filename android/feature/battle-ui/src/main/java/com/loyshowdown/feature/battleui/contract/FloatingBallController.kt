package com.loyshowdown.feature.battleui.contract

import android.content.Context
import android.os.Bundle

/**
 * 悬浮球服务控制器契约（ADR-007：FloatingBallService 实现保留在 app 壳，battle-ui 仅依赖契约）。
 *
 * 封装 app 壳悬浮球服务（前台服务 + 无障碍截屏）的启停与运行态查询，
 * 使 battle-ui 的悬浮助手相关屏幕不依赖具体 Service 实现。
 */
interface FloatingBallController {

    /** 启动悬浮球服务（前台服务；onCreate 显示悬浮球）。仅启动不绑定（适用于已有绑定的场景）。 */
    fun start(context: Context)

    /**
     * 启动并绑定悬浮球服务，同时传入战斗预选数据（2026-08-26 · 悬浮对战链路串联）。
     *
     * 与 [start] 的区别：额外执行 bindService 以建立 ServiceConnection，
     * 确保 onServiceConnected 回调触发并注册截图/面板等回调。
     * 同时通过 Intent extras 传递战斗预选数据（队伍 ID、双方首发索引、敌方阵容 JSON），
     * 供 FloatingBallService 在识别完成后增强 LineupSelectionPanel 载荷。
     *
     * @param battleContextExtras 战斗预选数据（键名由 FloatingBallService 常量定义）。
     */
    fun startWithBattleData(context: Context, battleContextExtras: Bundle)

    /**
     * 停止请求回调（2026-08-27 修复「停止按钮无效」）：宿主绑定（BIND_AUTO_CREATE）
     * 存在时 stopService 不会真正销毁服务——宿主须在此回调里执行解绑+停止的完整流程。
     * 由 app 壳（MainActivity）赋值；实现侧 [stop] 在 stopService 后触发。
     */
    var onStopRequested: (() -> Unit)?

    /** 停止悬浮球服务（onDestroy 移除悬浮球 + 释放截屏资源）。 */
    fun stop(context: Context)

    /** 悬浮球服务的类名（用于 ServiceConnection 回调匹配）。 */
    fun serviceClassName(): String

    /** 悬浮球服务是否运行中。 */
    fun isRunning(context: Context): Boolean

    /**
     * 无障碍截屏后端是否可用（2026-08-27 ·「无障碍为主 + 投影兜底」双后端决策）。
     *
     * 实际实现效果：API 30+ 且用户已在系统设置开启无障碍截屏服务。
     * 可用时悬浮球截图走无障碍通道，**零授权弹窗**；不可用回落 MediaProjection。
     */
    fun isAccessibilityCaptureAvailable(): Boolean

    /** 跳转系统无障碍设置页（引导用户开启截屏服务）。 */
    fun openAccessibilitySettings(context: Context)

    /**
     * 开启/关闭 debug overlay（识别区域可视化；2026-08-28，debug 门禁）。
     *
     * 实际实现效果：全屏半透明 overlay 叠加在游戏画面上，绘制识别区域矩形 + OCR 文本 + 场景信息。
     * 默认空实现（release 构建不暴露入口）。
     */
    fun setDebugOverlayEnabled(enabled: Boolean) {}

    // ── B3（2026-10-27 · ADR-201 D2）：权限页「唯一真源」所需查询/动作 ──
    // 默认实现保守（fail-closed / no-op），实现侧由 app 壳覆写转发真实状态。

    /**
     * 能力资格是否通过（fail-closed）。实现转发 app 壳 CapabilityGate；
     * 权限检查页资格行据此显示「已获资格 / 去首页申请」并禁用启动按钮。
     */
    fun isCapabilityAllowed(): Boolean = false

    /** VPN 采集授权是否已授予（VpnService.prepare()==null 即已授权且持久）。 */
    fun isVpnConsentGranted(context: Context): Boolean = false

    /**
     * 停止协议采集探针（VPN）。权限页「停止」必须与首页 stopAssistant 同口径：
     * 停悬浮球时连 VPN 采集一起停，防止「球停了采集还在跑」的三态错乱。
     */
    fun stopProtocolCapture(context: Context) {}

    companion object {
        // ── 战斗预选数据 Intent extras 键名（2026-08-26 · 契约收敛） ──
        // 键名契约归 battle-ui 契约层，app 壳 FloatingBallService 与主 App
        // 统一经此常量取键，禁止在 feature 侧引用 app 壳常量（依赖方向 app→feature）。
        /** 我方队伍 ID（String）。 */
        const val EXTRA_TEAM_ID = "battle_team_id"
        /** 我方首发精灵在队伍中的索引（Int，0-based）。 */
        const val EXTRA_MY_STARTER_INDEX = "battle_my_starter_index"
        /** 敌方首发精灵在敌方阵容中的索引（Int，0-based）。 */
        const val EXTRA_ENEMY_STARTER_INDEX = "battle_enemy_starter_index"
        /** 敌方阵容 JSON 数组字符串（[{name,form}]，最多 6 个）。 */
        const val EXTRA_ENEMY_PETS_JSON = "battle_enemy_pets_json"
    }
}
