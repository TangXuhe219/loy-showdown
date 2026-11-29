package com.loyshowdown.app.overlay.hud

import android.content.Context
import android.graphics.PixelFormat
import android.view.Gravity
import android.view.View
import android.view.ViewGroup
import android.view.WindowManager
import androidx.compose.runtime.Composable
import androidx.compose.ui.platform.ComposeView
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.LifecycleOwner
import androidx.lifecycle.LifecycleRegistry
import androidx.lifecycle.setViewTreeLifecycleOwner
import androidx.savedstate.SavedStateRegistry
import androidx.savedstate.SavedStateRegistryController
import androidx.savedstate.SavedStateRegistryOwner
import androidx.savedstate.setViewTreeSavedStateRegistryOwner

/**
 * HUD 多窗管理器 —— 悬浮助手 C 形态的窗口层（契约 `docs/契约_悬浮助手C_HUD_v1.md` §7.1）。
 *
 * 为什么「每块一个小窗」而不是「一个大窗 + 局部命中区」：
 * Android 的一个**可触摸** overlay 窗口会吞掉其矩形内全部触摸（透明像素也算），
 * `FLAG_NOT_TOUCH_MODAL` 只放行窗口**外**的触摸。HUD 要求「读数全穿透、只有折叠头/列表可点」，
 * 所以读块必须各自成窗并置 `FLAG_NOT_TOUCHABLE`，可点块单独成窗且不加该 flag。
 *
 * 与既有窗口的关系（不重复造轮子）：
 * - 悬浮球 / 完整面板 / 标定 debug overlay 仍由 [com.loyshowdown.app.overlay.FloatingBallService] 持有；
 * - 本类只管 HUD 窗，生命周期挂在同一个 Service 上（禁止新增第二个常驻服务，L1-016）；
 * - 层序：悬浮球必须始终在 HUD 之上（[raiseAbove] 由调用方在球显示后调一次）。
 *
 * ✅ 符合 L1-007/008（几何来自 [HudGeometry]，本类零坐标硬编码）、L1-016（窗口生命周期单点）、
 *    L2-017（非阻塞）、L3-005（内容由调用方给 Composable，i18n 在内容侧）
 *
 * ⚠️ 本文件尚未编译验证（本机磁盘 97–98%，按项目口径不在此跑 Gradle 全量构建）。
 */
class OverlayWindowManager(private val context: Context) {

    private val windowManager =
        context.getSystemService(Context.WINDOW_SERVICE) as WindowManager

    /** 所有 HUD 窗共用一套 lifecycle/savedState 桥（与 BattleOverlayWindow 同款，缺失会 FATAL）。 */
    private val owners = HostOwners()

    private class Host(
        val id: String,
        val root: ViewGroup,
        val content: ComposeView,
        var touchable: Boolean,
        var rect: HudGeometry.Rect,
    )

    private val hosts = LinkedHashMap<String, Host>()

    /** 已显示的块 id（顺序 = 添加顺序，便于诊断输出）。 */
    fun shownIds(): List<String> = hosts.keys.toList()

    /** 当前块矩形（供验收/证据落盘：屏上到底画在哪）。 */
    fun rects(): Map<String, HudGeometry.Rect> = hosts.mapValues { it.value.rect }

    /**
     * 新建或更新一个 HUD 块。
     *
     * @param id 块 id（与布局文件一致，如 `ally_pills`）
     * @param rect 已解算的像素矩形（[HudGeometry.resolve] 的输出）
     * @param touchable 是否可点（读块 false；折叠头/可滚列表 true）
     * @param content 该块的 Compose 内容
     */
    fun upsert(id: String, rect: HudGeometry.Rect, touchable: Boolean, content: @Composable () -> Unit) {
        val existing = hosts[id]
        if (existing != null) {
            applyRect(existing, rect)
            if (existing.touchable != touchable) {
                existing.touchable = touchable
                updateFlags(existing)
            }
            existing.content.setContent(content)
            return
        }
        val compose = ComposeView(context).apply { setContent(content) }
        val root = android.widget.FrameLayout(context).apply {
            // Owner 必须挂在窗口**根视图**上（包一层后 WindowRecomposer 从 host 查，
            // 只标在 ComposeView 子级查不到 → 挂载即 FATAL，2026-08-27 真机崩溃修复）。
            setViewTreeLifecycleOwner(owners)
            setViewTreeSavedStateRegistryOwner(owners)
            addView(
                compose,
                ViewGroup.LayoutParams(
                    ViewGroup.LayoutParams.MATCH_PARENT,
                    ViewGroup.LayoutParams.MATCH_PARENT,
                ),
            )
        }
        val host = Host(id, root, compose, touchable, rect)
        val params = buildParams(host)
        runCatching { windowManager.addView(root, params) }
            .onSuccess { hosts[id] = host }
            .onFailure { /* 缺 SYSTEM_ALERT_WINDOW / BadToken：不抛，调用方据 [isShown] 判定 */ }
    }

    /** 仅移动/改尺寸（内容不变时用，避免重设 content 触发多余重组）。 */
    fun updateRect(id: String, rect: HudGeometry.Rect) {
        hosts[id]?.let { applyRect(it, rect) }
    }

    /** 切换可点性（折叠态/展开态可能需要不同命中面）。 */
    fun setTouchable(id: String, touchable: Boolean) {
        val host = hosts[id] ?: return
        if (host.touchable == touchable) return
        host.touchable = touchable
        updateFlags(host)
    }

    fun remove(id: String) {
        val host = hosts.remove(id) ?: return
        runCatching { windowManager.removeView(host.root) }
    }

    /** 整组撤下（收起 HUD / 打开完整面板 / 离场）。 */
    fun removeAll() {
        for (id in hosts.keys.toList()) remove(id)
    }

    fun isShown(id: String): Boolean = hosts.containsKey(id)

    /**
     * 把某窗口抬到 HUD 之上（悬浮球用）。
     *
     * 实现方式：`updateViewLayout` 不足以改层序，Android 的 overlay 层序按添加顺序；
     * 因此对球的做法是「先移除再添加」——由调用方决定是否真的需要（球默认最后添加即在上）。
     * 这里只提供一次重排：把 [view] 从窗口移除后立即以原参数加回。
     */
    fun raiseAbove(view: View) {
        val params = view.layoutParams as? WindowManager.LayoutParams ?: return
        runCatching {
            // removeViewImmediate：同步摘除，避免同帧内 remove+add 的 "view not attached" 竞态。
            windowManager.removeViewImmediate(view)
            windowManager.addView(view, params)
        }
    }

    // ── 内部 ────────────────────────────────────────────────────────────────

    private fun buildParams(host: Host) = WindowManager.LayoutParams(
        wrapOr(host.rect.width),
        wrapOr(host.rect.height),
        WindowManager.LayoutParams.TYPE_APPLICATION_OVERLAY,
        flagsFor(host.touchable),
        PixelFormat.TRANSLUCENT,
    ).apply {
        // 坐标即屏幕像素：必须 LAYOUT_IN_SCREEN，否则 y 原点会被状态栏顶下来（契约 §3.3）。
        // R6c/R8：宽/高 <= 0 = **窗口自适应内容**（WRAP_CONTENT）。锚定侧由 rect.gravityEnd：
        // END → x = 屏宽 − 期望右缘 x（右对齐，敌方贴头像区右缘）；START → x = 左缘（我方生命格右缘向右）。
        // R10：windowAnimations=0——窗尺寸变化（印记展开等）不播系统弹出动画（用户判据）。
        windowAnimations = 0
        val wrapW = host.rect.width <= 0
        gravity = if (wrapW && host.rect.gravityEnd) Gravity.TOP or Gravity.END else Gravity.TOP or Gravity.START
        x = if (wrapW && host.rect.gravityEnd) {
            context.resources.displayMetrics.widthPixels - host.rect.left.toInt()
        } else {
            host.rect.left.toInt()
        }
        y = host.rect.top.toInt()
        if (android.os.Build.VERSION.SDK_INT >= android.os.Build.VERSION_CODES.P) {
            layoutInDisplayCutoutMode =
                WindowManager.LayoutParams.LAYOUT_IN_DISPLAY_CUTOUT_MODE_NEVER
        }
    }

    /** `<=0` = WRAP_CONTENT（自适应内容）；否则像素尺寸（至少 1px）。 */
    private fun wrapOr(v: Float): Int =
        if (v <= 0f) ViewGroup.LayoutParams.WRAP_CONTENT else v.toInt().coerceAtLeast(1)

    private fun flagsFor(touchable: Boolean): Int {
        var f = WindowManager.LayoutParams.FLAG_NOT_FOCUSABLE or
            WindowManager.LayoutParams.FLAG_LAYOUT_IN_SCREEN or
            WindowManager.LayoutParams.FLAG_LAYOUT_NO_LIMITS
        f = if (touchable) {
            // 可点窗：不加 NOT_TOUCHABLE；加 NOT_TOUCH_MODAL 让窗口**外**的触摸仍到游戏。
            f or WindowManager.LayoutParams.FLAG_NOT_TOUCH_MODAL
        } else {
            f or WindowManager.LayoutParams.FLAG_NOT_TOUCHABLE
        }
        return f
    }

    private fun applyRect(host: Host, rect: HudGeometry.Rect) {
        host.rect = rect
        val params = host.root.layoutParams as? WindowManager.LayoutParams ?: return
        params.width = wrapOr(rect.width)
        params.height = wrapOr(rect.height)
        val wrapEnd = rect.width <= 0 && rect.gravityEnd
        params.gravity = if (wrapEnd) Gravity.TOP or Gravity.END else Gravity.TOP or Gravity.START
        params.x = if (wrapEnd) {
            context.resources.displayMetrics.widthPixels - rect.left.toInt()
        } else {
            rect.left.toInt()
        }
        params.y = rect.top.toInt()
        runCatching { windowManager.updateViewLayout(host.root, params) }
    }

    private fun updateFlags(host: Host) {
        val params = host.root.layoutParams as? WindowManager.LayoutParams ?: return
        params.flags = flagsFor(host.touchable)
        runCatching { windowManager.updateViewLayout(host.root, params) }
    }

    /** HUD 窗共用的 lifecycle/savedState 桥（RESUMED 常驻，与主面板同款）。 */
    private class HostOwners : LifecycleOwner, SavedStateRegistryOwner {
        private val registry = LifecycleRegistry(this)
        private val savedState = SavedStateRegistryController.create(this)

        override val lifecycle: Lifecycle get() = registry
        override val savedStateRegistry: SavedStateRegistry get() = savedState.savedStateRegistry

        init {
            savedState.performRestore(null)
            registry.currentState = Lifecycle.State.RESUMED
        }
    }
}
