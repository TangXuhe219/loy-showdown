package com.loyshowdown.feature.account.easter

import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow

/**
 * 彩蛋口令准入状态（**进程级会话**，与 Web 端 stores/easterEggStore 同口径）。
 *
 * 语义 = 口令准入闸：只有从关于页命中口令（[unlock]）之后彩蛋页才渲染；否则
 * [EasterEggScreen] 立即退回上一页，且不渲染任何内容。
 *
 * 生命周期：随进程存活（进程被杀 / 冷启动后需重新输口令）。刻意**不落 DataStore** ——
 * 落盘就变成「解锁一次、此后永久可进」，与本意相反（同 Web 端刻意不用 localStorage）。
 *
 * 现状核查（2026-10-06）：Android **没有** URL 直入彩蛋页的路径 —— 深链解析
 * com.loyshowdown.app.navigation.DeepLinkParser 是**闭集**（只产出 lineup_scan_result /
 * article_detail / pets 三类路由，其余一律回 null 回根页），当前唯一入口是 AboutScreen
 * 的口令弹窗。本闸门因此是「口令准入」这条不变量的**声明式兜底**：将来新增深链 /
 * 快捷方式 / 通知跳转时，不必再记得补一道判断。
 *
 * ⚠️ 这不是安全边界：状态在客户端内存里，反编译或改一行即可绕过（同 EasterEggConfig 口径）。
 *
 * ✅ 符合 L1-014（状态提升到全局容器）、L1-016（准入口径单点）
 */
object EasterEggUnlockState {

    private val _unlocked = MutableStateFlow(false)

    /** 是否已通过口令（Compose 侧以 collectAsStateWithLifecycle 消费） */
    val unlocked: StateFlow<Boolean> = _unlocked.asStateFlow()

    /** 口令命中后置位（AboutScreen 提交口令成功时调用，**须在 navigate 之前**）。 */
    fun unlock() {
        _unlocked.value = true
    }

    /**
     * 重新上锁（EasterEggScreen 销毁时调用）。
     *
     * 语义 = 用户口径「不能直接跳回来」：退回关于页后闸门即关闭，
     * 想再进必须重新输一次口令。
     */
    fun lock() {
        _unlocked.value = false
    }
}
