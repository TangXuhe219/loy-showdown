package com.loyshowdown.spectate.core.a11y

import android.accessibilityservice.AccessibilityService
import android.accessibilityservice.GestureDescription
import android.accessibilityservice.AccessibilityService.GestureResultCallback
import android.graphics.Bitmap
import android.graphics.Path
import android.graphics.Rect
import android.os.Build
import android.os.Bundle
import android.util.Log
import android.view.accessibility.AccessibilityEvent
import android.view.accessibility.AccessibilityNodeInfo
import java.util.concurrent.Executors

/**
 * 监控应用的**设备驱动**：截屏 / 手势 / 节点读写（ADR-416 · 2026-11-26）。
 *
 * 与主应用 `com.loyshowdown.app.overlay.AccessibilityCaptureService` 的关系：
 * - 两者都是「Android 无障碍能力的薄适配层」，**业务判据（导航状态机）只有一份**，
 *   在 `:spectate-core` 的 [com.loyshowdown.spectate.core.nav.SpectateNavEngine]；
 * - 本类存在的理由：监控应用是**独立包名/独立进程**，无障碍服务必须在自身应用清单声明，
 *   无法直接复用主应用的 Service 子类（系统按 uid 绑定）。故此处只做能力适配，零业务逻辑。
 *   `[TODO-416-P4]` 后续可把公共实现下沉为 `:spectate-core` 的无障碍基类，两端 `extends`。
 *
 * 能力：
 * - `takeScreenshot`（API 30+，配置 `canTakeScreenshot`）
 * - `dispatchGesture` 点击/长按/滑动（配置 `canPerformGestures`）
 * - 节点读写：`ACTION_SET_TEXT` 直写、读任意窗口 EditText 文本、`ACTION_PASTE`
 *   （需 `canRetrieveWindowContent` + `flagRetrieveInteractiveWindows`，见配置 xml）
 *
 * ✅ L1-003（无业务判断）、L1-013（设备能力单点收口）
 */
class SpectateA11yService : AccessibilityService() {

    companion object {
        private const val TAG = "LoySpectateA11y"

        @Volatile
        private var instance: SpectateA11yService? = null

        val isAvailable: Boolean get() = instance != null

        /** 发起整屏截屏；false = 服务未连接。 */
        fun takeScreenshot(callback: (Bitmap?) -> Unit): Boolean {
            val svc = instance ?: return false
            return svc.capture(callback)
        }

        /** 注入点击。 */
        fun tap(x: Float, y: Float): Boolean {
            val svc = instance ?: return false
            return svc.dispatchTap(x, y)
        }

        /**
         * 原地点击（零位移 + 120ms）：给游戏内小图标按钮用。
         *
         * 为什么与 [tap] 分开：`tap` 带 4px 位移（为原生 EditText 覆盖层设计），
         * 部分游戏按钮会把位移识别成滑动而忽略点击（2026-11-30 K20 Pro 小奖杯实测）。
         */
        fun tapExact(x: Float, y: Float): Boolean {
            val svc = instance ?: return false
            return svc.dispatchSwipe(x, y, x, y, 120L)
        }

        /** 注入长按（同起止点 + duration；零位移在部分机型不触发长按，故带 2px 位移）。 */
        fun longPress(x: Float, y: Float, durationMs: Long = 900L): Boolean {
            val svc = instance ?: return false
            return svc.dispatchSwipe(x, y, x + 2f, y, durationMs)
        }

        /** 注入滑动。 */
        fun swipe(x1: Float, y1: Float, x2: Float, y2: Float, durationMs: Long = 250L): Boolean {
            val svc = instance ?: return false
            return svc.dispatchSwipe(x1, y1, x2, y2, durationMs)
        }

        /**
         * 前台窗口包名（用于「现在到底在哪个 App」的硬判据）。
         *
         * 必须有这个：2026-11-27 实测引擎在我们自己的 App 界面里跑判据——
         * 我们的紫色按钮让 `isWorldScreen` 的像素判据误判成「已在世界」，
         * 于是既不拉起游戏、也找不到「进入世界」，整轮空转报 no_world。
         */
        fun foregroundPackage(): String? {
            val svc = instance ?: return null
            return runCatching { svc.rootInActiveWindow?.packageName?.toString() }.getOrNull()
        }

        /**
         * 系统返回键（关面板用）。
         *
         * 为什么用返回而不是点面板右上角 X：X 是纯图形、位置随面板/宽高比变化，
         * 2026-11-27 A 端实测按标定坐标点空（差 160px），面板关不掉导致下一轮空转；
         * 返回键是系统语义，不依赖坐标。
         */
        fun back(): Boolean {
            val svc = instance ?: return false
            return runCatching { svc.performGlobalAction(GLOBAL_ACTION_BACK) }.getOrDefault(false)
        }

        /** 给焦点可编辑节点写文本（`ACTION_SET_TEXT`，不需要焦点/输入法）。 */
        fun writeText(text: String): Boolean {
            val svc = instance ?: return false
            return svc.writeToFocused(text)
        }

        /** 给任意窗口里第一个可编辑节点写文本（**首选**：不依赖焦点/键盘）。 */
        fun writeAnyEditable(text: String): Boolean {
            val svc = instance ?: return false
            return svc.writeToAnyEditable(text)
        }

        /**
         * **是否存在可编辑节点**（与「文本是否为空」严格分开）。
         *
         * 为什么必须分开（2026-11-26 B 端云机事故）：空输入框的 `node.text` 是 **null**，
         * 早前用「editableText() != null」当存在性判据 ⇒ 框明明在也恒判「没有」，
         * 于是反复重点输入框把它点收起，最终报 input_failed。
         */
        fun hasEditable(): Boolean {
            val svc = instance ?: return false
            return svc.hasAnyEditable()
        }

        /** 读任意窗口里第一个 EditText 的文本（不依赖焦点）；空框返回 null。 */
        fun editableText(): String? {
            val svc = instance ?: return null
            return svc.readAnyEditable()
        }

        /** 对焦点可编辑节点程序化粘贴（`ACTION_PASTE`）。 */
        fun pasteFocused(): Boolean {
            val svc = instance ?: return false
            return svc.pasteIntoFocused()
        }
    }

    /**
     * 截屏回调专用执行器。
     *
     * **必须与诊断/其它任务隔离**（2026-11-27 A 端实测事故）：早前它和「节点树自检」
     * 共用一个单线程 executor，自检是 `while(true)+sleep` 的死循环，把执行器占死后
     * `takeScreenshot` 的回调永远排不上队 ⇒ 每次取帧都超时 ⇒ 引擎在标题页原地卡死，
     * 且没有任何错误日志（表现为「不点进入世界」）。
     */
    private val screenshotExecutor = Executors.newSingleThreadExecutor { r ->
        Thread(r, "loy-spectate-shot").apply { isDaemon = true }
    }

    private val executor = Executors.newSingleThreadExecutor()

    override fun onServiceConnected() {
        super.onServiceConnected()
        instance = this
        Log.i(TAG, "无障碍服务已连接")
        startTreeDump()
    }

    /**
     * 全树 BFS 统计（诊断用）：返回 (节点数, 最大深度, 首个可编辑节点描述或 "none")。
     *
     * 与 [findEditable] 的区别：这里**不提前 return**，走完整棵树，用于判断
     * 「树是空的 / 有树但没有可编辑节点 / 可编辑节点在很深的地方」。
     */
    private fun scanTree(root: AccessibilityNodeInfo): Triple<Int, Int, String> {
        var count = 0
        var maxDepth = 0
        var editable = "none"
        val queue = ArrayDeque<Pair<AccessibilityNodeInfo, Int>>()
        queue.add(root to 0)
        while (queue.isNotEmpty() && count < 3_000) {
            val (n, d) = queue.removeFirst()
            count++
            if (d > maxDepth) maxDepth = d
            if (editable == "none" &&
                (n.isEditable || n.className?.toString()?.contains("EditText") == true)
            ) {
                val r = Rect()
                n.getBoundsInScreen(r)
                editable = "${n.className}@${r.toShortString()}"
            }
            if (d >= 20) continue
            for (i in 0 until n.childCount) {
                val c = n.getChild(i) ?: continue
                queue.add(c to d + 1)
            }
        }
        return Triple(count, maxDepth, editable)
    }

    /**
     * 调试期节点树自检（每 3s 打一次，仅 debug 包）。
     *
     * 存在理由：B 端云机上「uiautomator 看得见 EditText、服务看不见」这一现象必须靠
     * 服务**自己**的视角来判定（活动窗口 / 窗口列表 / 各自 childCount / flags），
     * 否则只能在「输入失败」这句结果里打转（用户口径：复刻到出问题那一步再改）。
     */
    private fun startTreeDump() {
        val debuggable = (applicationInfo.flags and android.content.pm.ApplicationInfo.FLAG_DEBUGGABLE) != 0
        if (!debuggable) return
        // 独立线程跑自检（**不得占 executor**：那会饿死截屏回调，见 screenshotExecutor 注释）
        Thread({
            while (instance === this@SpectateA11yService) {
                try {
                    val root = rootInActiveWindow
                    val ws = windows
                    val flagsDesc = "flags=0x${Integer.toHexString(serviceInfo?.flags ?: 0)}"
                    // 关键信息是「BFS 能不能走到可编辑节点」，不是根节点 childCount
                    val scan = root?.let { scanTree(it) }
                    Log.i(
                        TAG,
                        "TREE $flagsDesc root=${root?.packageName} nodes=${scan?.first ?: 0} " +
                            "maxDepth=${scan?.second ?: 0} editable=${scan?.third ?: "none"} " +
                            "windows=${ws?.size ?: 0}[" +
                            (ws?.joinToString(",") { w ->
                                val r = w.root
                                "id=${w.id},type=${w.type},${r?.packageName}"
                            } ?: "") + "]",
                    )
                } catch (t: Throwable) {
                    Log.w(TAG, "TREE 异常: ${t.javaClass.simpleName}: ${t.message}")
                }
                Thread.sleep(3_000L)
            }
        }, "loy-spectate-treedump").apply { isDaemon = true }.start()
    }

    override fun onAccessibilityEvent(event: AccessibilityEvent?) = Unit

    override fun onInterrupt() = Unit

    override fun onDestroy() {
        instance = null
        executor.shutdown()
        super.onDestroy()
    }

    // ── 截屏 ────────────────────────────────────────────────────────

    private fun capture(callback: (Bitmap?) -> Unit): Boolean {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.R) {
            callback(null)
            return false
        }
        return try {
            takeScreenshot(
                0, // 默认屏幕（AccessibilityService.takeScreenshot 的 displayId）
                screenshotExecutor,
                object : TakeScreenshotCallback {
                    override fun onSuccess(screenshot: ScreenshotResult) {
                        val bmp = Bitmap.wrapHardwareBuffer(screenshot.hardwareBuffer, screenshot.colorSpace)
                        screenshot.hardwareBuffer.close()
                        callback(bmp?.copy(Bitmap.Config.ARGB_8888, false))
                    }

                    override fun onFailure(errorCode: Int) {
                        Log.w(TAG, "截屏失败 errorCode=$errorCode")
                        callback(null)
                    }
                },
            )
            true
        } catch (t: Throwable) {
            Log.w(TAG, "截屏异常: ${t.javaClass.simpleName}")
            callback(null)
            false
        }
    }

    // ── 手势 ────────────────────────────────────────────────────────

    /**
     * 点击 = 带 4px 位移 + 90ms 时长的短划（不是零长度路径）。
     *
     * 实测（2026-11-26 B 端云机）：游戏把搜索框做成原生 `EditText` 覆盖层，
     * **零长度路径的 dispatchGesture 点在它上面不生效**（同坐标 adb 真实触摸 3s 内
     * 就弹出输入框，手势连点 3 次始终没有节点）。加位移+时长后等同于一次真实短触。
     */
    private fun dispatchTap(x: Float, y: Float): Boolean =
        dispatchSwipe(x, y, x + 4f, y, 90L)

    private fun dispatchSwipe(x1: Float, y1: Float, x2: Float, y2: Float, durationMs: Long): Boolean {
        return try {
            val path = Path().apply {
                moveTo(x1, y1)
                if (x1 != x2 || y1 != y2) lineTo(x2, y2)
            }
            val stroke = GestureDescription.StrokeDescription(path, 0L, durationMs)
            val gesture = GestureDescription.Builder().addStroke(stroke).build()
            val cb = object : GestureResultCallback() {
                override fun onCompleted(g: GestureDescription?) {
                    Log.i(TAG, "手势完成 (${x1.toInt()},${y1.toInt()})")
                }

                override fun onCancelled(g: GestureDescription?) {
                    Log.w(TAG, "手势被系统取消 (${x1.toInt()},${y1.toInt()})")
                }
            }
            dispatchGesture(gesture, cb, null)
        } catch (t: Throwable) {
            Log.w(TAG, "手势注入失败: ${t.javaClass.simpleName}")
            false
        }
    }

    // ── 节点读写 ────────────────────────────────────────────────────

    private fun writeToFocused(text: String): Boolean {
        return try {
            val root = rootInActiveWindow ?: return false
            val focused = root.findFocus(AccessibilityNodeInfo.FOCUS_INPUT) ?: return false
            if (!focused.isEditable) return false
            val args = Bundle().apply {
                putCharSequence(AccessibilityNodeInfo.ACTION_ARGUMENT_SET_TEXT_CHARSEQUENCE, text)
            }
            focused.performAction(AccessibilityNodeInfo.ACTION_SET_TEXT, args)
        } catch (t: Throwable) {
            Log.w(TAG, "写焦点节点失败: ${t.javaClass.simpleName}")
            false
        }
    }

    private fun writeToAnyEditable(text: String): Boolean {
        return try {
            val node = findAnyEditable() ?: return false
            val args = Bundle().apply {
                putCharSequence(AccessibilityNodeInfo.ACTION_ARGUMENT_SET_TEXT_CHARSEQUENCE, text)
            }
            val ok = node.performAction(AccessibilityNodeInfo.ACTION_SET_TEXT, args)
            Log.i(TAG, "writeAnyEditable: cls=${node.className} ok=$ok")
            ok
        } catch (t: Throwable) {
            Log.w(TAG, "写任意节点失败: ${t.javaClass.simpleName}")
            false
        }
    }

    private fun readAnyEditable(): String? = try {
        findAnyEditable()?.text?.toString()
    } catch (t: Throwable) {
        // 静默 catch 会把「读不到」伪装成「没有输入框」，实测排查全靠这条日志
        Log.w(TAG, "readAnyEditable 异常: ${t.javaClass.simpleName}: ${t.message}")
        null
    }

    /** 只看节点在不在，不看文本（空框 text=null）。 */
    private fun hasAnyEditable(): Boolean = try {
        findAnyEditable() != null
    } catch (t: Throwable) {
        Log.w(TAG, "hasAnyEditable 异常: ${t.javaClass.simpleName}: ${t.message}")
        false
    }

    private fun pasteIntoFocused(): Boolean {
        return try {
            val root = rootInActiveWindow ?: return false
            val focused = root.findFocus(AccessibilityNodeInfo.FOCUS_INPUT) ?: return false
            if (!focused.isEditable) return false
            focused.performAction(AccessibilityNodeInfo.ACTION_PASTE)
        } catch (t: Throwable) {
            false
        }
    }

    /**
     * 活动窗口优先，其次任意窗口里第一个可编辑节点。
     *
     * 诊断留痕（2026-11-26 B 端云机）：找不到时把「窗口数 / 各窗口包名与根节点空否」
     * 打进日志——否则只能看到「输入失败」，无法区分「面板没开」与「节点看不见」。
     */
    private fun findAnyEditable(): AccessibilityNodeInfo? {
        val root = try {
            rootInActiveWindow
        } catch (t: Throwable) {
            Log.w(TAG, "rootInActiveWindow 异常: ${t.javaClass.simpleName}: ${t.message}")
            null
        }
        if (root == null) Log.w(TAG, "findAnyEditable: rootInActiveWindow=null") else {
            findEditable(root)?.let { return it }
            Log.w(TAG, "findAnyEditable: 活动窗口内无可编辑节点 pkg=${root.packageName}")
        }
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.LOLLIPOP) {
            val ws = try {
                windows
            } catch (t: Throwable) {
                Log.w(TAG, "windows 读取异常: ${t.javaClass.simpleName}: ${t.message}")
                null
            }
            ws?.forEach { w ->
                w.root?.let { r -> findEditable(r)?.let { return it } }
            }
            if (ws.isNullOrEmpty()) {
                Log.w(TAG, "findAnyEditable: windows 为空（未获 flagRetrieveInteractiveWindows？）")
            } else {
                val desc = ws.joinToString(",") { w ->
                    val o = w.root
                    if (o == null) "无根" else "${o.packageName}#${o.childCount}"
                }
                Log.w(TAG, "findAnyEditable: 全部窗口无可编辑节点 windows=[$desc]")
            }
        }
        return null
    }

    /** BFS 找第一个可编辑节点（深度上限 12，避免大树拖慢）。 */
    private fun findEditable(root: AccessibilityNodeInfo): AccessibilityNodeInfo? {
        val queue = ArrayDeque<Pair<AccessibilityNodeInfo, Int>>()
        queue.add(root to 0)
        while (queue.isNotEmpty()) {
            val (n, d) = queue.removeFirst()
            // `isEditable` 对 NAF 节点可能为 false，但类名仍是 EditText（B 端实测
            // bounds=[0,635][1280,720] focused=true 的输入框就是这种）⇒ 双判据
            if (n.isEditable || n.className?.toString()?.contains("EditText") == true) return n
            if (d >= 12) continue
            for (i in 0 until n.childCount) {
                val c = n.getChild(i) ?: continue
                queue.add(c to d + 1)
            }
        }
        return null
    }

    /** 读当前焦点可编辑节点的边界（诊断用）。 */
    fun focusedEditableBounds(): Rect? {
        return try {
            val root = rootInActiveWindow ?: return null
            val focused = root.findFocus(AccessibilityNodeInfo.FOCUS_INPUT) ?: return null
            if (!focused.isEditable) return null
            Rect().also { focused.getBoundsInScreen(it) }
        } catch (t: Throwable) {
            null
        }
    }
}
