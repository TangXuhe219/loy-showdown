package com.loyshowdown.app.overlay

import android.accessibilityservice.AccessibilityService
import android.accessibilityservice.AccessibilityService.TakeScreenshotCallback
import android.accessibilityservice.AccessibilityService.ScreenshotResult
import android.accessibilityservice.GestureDescription
import android.graphics.Bitmap
import android.graphics.Matrix
import android.graphics.Path
import android.os.Build
import android.os.Bundle
import android.os.Handler
import android.os.Looper
import android.util.Log
import android.view.accessibility.AccessibilityEvent
import android.view.accessibility.AccessibilityNodeInfo
import java.util.concurrent.ExecutorService
import java.util.concurrent.Executors

/**
 * 无障碍截屏服务（2026-08-27 ·「无障碍为主 + 投影兜底」路线，ADR-030 附带决策）。
 *
 * 实际实现效果：
 * - 用户在系统设置中开启本服务后，通过 [AccessibilityService.takeScreenshot]
 *   （API 30+）直接抓取整屏帧——**一次开启永久有效，无需每次会话弹 MediaProjection 授权窗**。
 * - 解决 HyperOS 上旋转过渡期反复回收授权框、覆盖安装后授权丢失等历史顽疾。
 * - 与 [ScreenCaptureManager]（MediaProjection 后端）互为双后端：
 *   FloatingBallService 截图时优先走本服务，未开启则回落投影授权路径。
 *
 * 边界说明（用户隐私最小化原则）：
 * - 不监听任何可读事件（onAccessibilityEvent 空实现），仅注册 canTakeScreenshot 能力；
 * - 截屏帧只在进程内流转（识别管线 / PNG 缓存），不出设备。
 *
 * ✅ 符合 L1-016（新能力 = 加一层适配器）、L2-008（单一职责）、F10（小而专注）
 */
class AccessibilityCaptureService : AccessibilityService() {

    companion object {
        private const val TAG = "LoyAccessibility"

        /**
         * 一次性调试开关：把方向归一化后的首帧转储 PNG 到应用外部目录，用于锁定
         * 竖屏→横屏的 90° 旋转方向（顺时针/逆时针）。验证方向后置回 false，避免
         * 每帧落盘拖慢识别（2026-09-05 真机定位：验证模式写 PNG+json 曾致一帧 41s）。
         *
         * 2026-09-08：18ff59fe 提交时忘置回 false，每帧 1-2 张全分辨率 PNG 落盘，
         * 摧毁 200ms 识别节奏并整段错过横幅显示窗口。方向已验证（顺时针 90°），
         * 按注释约定关闭。
         */
        private const val DEBUG_DUMP_ROTATED = false
        /** A4：调试帧转储上限（防 `DEBUG_DUMP_ROTATED=true` 长局把磁盘写满）。 */
        private const val MAX_DEBUG_DUMP_FILES = 40
        @Volatile
        var instance: AccessibilityCaptureService? = null
            private set

        /** 无障碍截屏是否可用（API 30+ 且服务已开启连接）。 */
        val isAvailable: Boolean
            get() = Build.VERSION.SDK_INT >= Build.VERSION_CODES.R && instance != null

        /**
         * 发起一次整屏截屏（异步）。
         *
         * @param callback 主线程回调；null 表示本次抓帧失败（调用方自行决定是否回落投影）。
         * @return 是否成功受理该请求（false = 服务不可用，应立即走投影兜底）。
         */
        fun takeScreenshot(callback: (Bitmap?) -> Unit): Boolean {
            val service = instance ?: return false
            // ADR-437：画面识别关闭 = 纯协议模式，无障碍截屏后端同口径拒绝受理
            // （返回 false 让调用方按「本帧不可用」降级，不回落投影、不点亮系统提示）。
            if (!VisionCapturePrefs.isEnabled(service)) return false
            return service.capture(callback)
        }

        /**
         * 注入一次点击（无障碍手势通道，`canPerformGestures` 能力）。
         *
         * 用途：开发者模式「羁绊排行采集」驱动游戏 UI。与 `adb shell input tap` 同一套
         * 系统输入注入（`InputManager.injectInputEvent`），实机已验证游戏会接受
         * （2026-11-20 小米 14：点 `▶` 成功切换精灵形态）。
         *
         * @return false = 服务未连接 / 未声明手势能力（调用方应提示用户先去开启无障碍）
         */
        fun tap(x: Float, y: Float, callback: ((Boolean) -> Unit)? = null): Boolean {
            val service = instance ?: return false
            return service.dispatchTap(x, y, callback)
        }

        /** 注入一次滑动（选择器翻页用）。 */
        fun swipe(
            x1: Float,
            y1: Float,
            x2: Float,
            y2: Float,
            durationMs: Long = 250L,
            callback: ((Boolean) -> Unit)? = null,
        ): Boolean {
            val service = instance ?: return false
            return service.dispatchSwipe(x1, y1, x2, y2, durationMs, callback)
        }

        /**
         * 对当前输入焦点节点写入文本（`ACTION_SET_TEXT`）。观战导航（ADR-411 M1b）用。
         *
         * 实际实现效果：仅当焦点节点 `isEditable` 时生效；游戏若用自绘输入框 / 隐藏 IME
         * 节点不暴露可编辑节点则返回 false——调用方走「剪贴板 + 长按粘贴」兜底，不在这里猜。
         */
        fun setTextOnFocus(text: String): Boolean {
            val service = instance ?: return false
            return service.setTextOnFocusedNode(text)
        }

        /**
         * 在**输入法窗口**里找一个可编辑节点，执行 `ACTION_PASTE`（程序化粘贴）。
         *
         * 用途（ADR-411 M1b+，2026-11-26 用户口径）：观战采集的 uin 走剪贴板时，**不要点**
         * 输入法/系统弹出的「粘贴」按钮（各机型/各输入法位置与文案都不同），而是直接用无障碍
         * 动作粘贴。横屏小输入框常进「全屏提取模式」，真正可编辑的 EditText 在**输入法窗口**里
         * （游戏自己的输入框是自绘的、不在无障碍树里），所以遍历 TYPE_INPUT_METHOD 窗口。
         *
         * 前置：服务配置需 `flagRetrieveInteractiveWindows`；剪贴板已有内容。
         * 返回 false = 没找到可编辑节点或粘贴动作被拒（调用方回落「长按 → 点粘贴」或人工通道）。
         */
        fun pasteInImeWindow(): Boolean {
            val service = instance ?: return false
            return service.pasteInImeWindowInternal()
        }

        /**
         * 读**当前焦点可编辑节点**的文本（`null` = 没有焦点输入框或未授予窗口内容读取）。
         *
         * 2026-11-26 实机取证：游戏搜索框就是 `android.widget.EditText editable=true focus=true`，
         * 位于**游戏窗口**（不是输入法窗口）⇒ 输入校验可以**直接读节点文本**做精确比对，
         * 不必再靠 OCR 近似匹配（OCR 曾把双写串当通过）。
         */
        fun focusedEditableText(): String? {
            val service = instance ?: return null
            return service.focusedEditableTextInternal()
        }

        /** 对焦点可编辑节点执行**程序化粘贴**（`ACTION_PASTE`），不点任何弹窗按钮。 */
        fun pasteOnFocusedEditable(): Boolean {
            val service = instance ?: return false
            return service.pasteOnFocusedEditableInternal()
        }

        /**
         * 直接给**任意窗口里第一个可编辑节点**写文本（`ACTION_SET_TEXT`，**不需要焦点/输入法**）。
         *
         * 依据（2026-11-26 用户实机观察）：采集端写入时输入法根本没弹出来，文本却已经上屏
         * ⇒ 说明 `ACTION_SET_TEXT` 是直接改节点内容，和「有没有键盘/焦点」无关。
         * 这比「点输入框 → 等键盘 → 等焦点就绪」稳得多（后者在真机上常等不到，还会误点）。
         *
         * @return true = 动作被节点接受（是否真写进去由调用方回读校验）
         */
        fun writeAnyEditable(text: String): Boolean {
            val service = instance ?: return false
            return service.writeAnyEditableInternal(text)
        }

        /**
         * 读**任意窗口里第一个 EditText 的文本**（不依赖焦点）。
         *
         * 为什么需要：粘贴/写入后游戏可能立刻收键盘 ⇒ 焦点节点消失，[focusedEditableText]
         * 读到 null，回读校验误判失败（2026-11-26 18:25 实测 CLIP_MISMATCH got=null）。
         * 按窗口树找 EditText 节点则不受焦点变化影响。
         */
        fun editableTextAnyWindow(): String? {
            val service = instance ?: return null
            return service.editableTextAnyWindowInternal()
        }

        /** 诊断：把当前所有窗口 + 前若干节点打进 logcat（`LoyAccessibility: WINDOW ...`）。 */
        fun dumpWindows(tag: String): Boolean {
            val service = instance ?: return false
            service.dumpWindowsInternal(tag)
            return true
        }
    }

    /** 对焦点可编辑节点写入文本；见 [setTextOnFocus] 的语义说明。 */
    private fun setTextOnFocusedNode(text: String): Boolean {
        return try {
            val root = rootInActiveWindow ?: return false
            val focused = root.findFocus(AccessibilityNodeInfo.FOCUS_INPUT) ?: return false
            if (!focused.isEditable) return false
            val args = Bundle().apply {
                putCharSequence(AccessibilityNodeInfo.ACTION_ARGUMENT_SET_TEXT_CHARSEQUENCE, text)
            }
            focused.performAction(AccessibilityNodeInfo.ACTION_SET_TEXT, args)
        } catch (e: Exception) {
            Log.w(TAG, "setTextOnFocusedNode 失败: ${e.javaClass.simpleName}")
            false
        }
    }

    /** 截屏回调线程池（框架要求传 Executor；单线程足够）。 */
    private val executor: ExecutorService by lazy { Executors.newSingleThreadExecutor() }

    /**
     * 焦点可编辑节点（`FOCUS_INPUT` 且 isEditable）。游戏搜索框实测就是这个形态。
     * 返回 null = 当前没有聚焦输入框（键盘没弹出来/焦点在别处）。
     */
    private fun focusedEditableNodeInternal(): AccessibilityNodeInfo? = try {
        val root = rootInActiveWindow ?: return null
        val focused = root.findFocus(AccessibilityNodeInfo.FOCUS_INPUT) ?: return null
        if (focused.isEditable) focused else null
    } catch (e: Exception) {
        Log.w(TAG, "focusedEditableNode 失败: ${e.javaClass.simpleName}")
        null
    }

    /** 见 [writeAnyEditable]。 */
    private fun writeAnyEditableInternal(text: String): Boolean = try {
        val roots = mutableListOf<AccessibilityNodeInfo>()
        rootInActiveWindow?.let { roots.add(it) }
        windows?.forEach { w -> w.root?.let { roots.add(it) } }
        var done = false
        for (r in roots) {
            val n = findEditable(r) ?: continue
            val args = Bundle().apply {
                putCharSequence(AccessibilityNodeInfo.ACTION_ARGUMENT_SET_TEXT_CHARSEQUENCE, text)
            }
            done = n.performAction(AccessibilityNodeInfo.ACTION_SET_TEXT, args)
            Log.i(TAG, "writeAnyEditable: cls=${n.className} text=$text ok=$done")
            break
        }
        done
    } catch (e: Exception) {
        Log.w(TAG, "writeAnyEditable 失败: ${e.javaClass.simpleName}")
        false
    }

    private fun focusedEditableTextInternal(): String? =
        runCatching { focusedEditableNodeInternal()?.text?.toString() }.getOrNull()

    /**
     * 任意窗口里第一个可编辑节点（优先 EditText），不依赖焦点。
     *
     * 实现：先看活动窗口根，再遍历所有窗口（含输入法窗口）；对每个窗口 BFS 找
     * `isEditable` 节点。只读文本，不点、不写。
     */
    private fun editableTextAnyWindowInternal(): String? = try {
        val roots = mutableListOf<AccessibilityNodeInfo>()
        rootInActiveWindow?.let { roots.add(it) }
        windows?.forEach { w -> w.root?.let { roots.add(it) } }
        var text: String? = null
        for (r in roots) {
            val n = findEditable(r)
            if (n != null) {
                text = n.text?.toString()
                break
            }
        }
        text
    } catch (e: Exception) {
        Log.w(TAG, "editableTextAnyWindow 失败: ${e.javaClass.simpleName}")
        null
    }

    /**
     * 程序化粘贴（用户 2026-11-26 口径：**用粘贴的代码，不点弹出来的粘贴按钮**）。
     *
     * 实测（2026-11-26 18:03 窗口树）：游戏搜索框 = `android.widget.EditText editable=true
     * focus=true`，且就在**游戏窗口**里（不是输入法窗口）⇒ 直接对它 `ACTION_PASTE` 即可，
     * 完全不依赖讯飞/搜狗弹窗的「粘贴」按钮位置。
     */
    private fun pasteOnFocusedEditableInternal(): Boolean {
        val node = focusedEditableNodeInternal() ?: run {
            Log.i(TAG, "pasteOnFocusedEditable: no_focused_editable")
            return false
        }
        val ok = node.performAction(AccessibilityNodeInfo.ACTION_PASTE)
        Log.i(TAG, "pasteOnFocusedEditable: cls=${node.className} ok=$ok")
        return ok
    }

    /**
     * 程序化粘贴（见 [pasteInImeWindow]）：遍历窗口 → 取输入法窗口 → 找可编辑节点 → ACTION_PASTE。
     *
     * 实测要点（2026-11-26 小米 14 / 横屏游戏）：游戏搜索框是自绘控件、无障碍树里没有节点；
     * 点它之后系统会进「全屏提取模式」，真正可编辑的 EditText 出现在**输入法窗口**里，所以
     * 必须枚举 `TYPE_INPUT_METHOD` 窗口而不是 `rootInActiveWindow`。
     */
    private fun pasteInImeWindowInternal(): Boolean {
        return try {
            val wins = windows ?: return false
            for (w in wins) {
                if (w.type != android.view.accessibility.AccessibilityWindowInfo.TYPE_INPUT_METHOD) continue
                val root = w.root ?: continue
                val target = findEditable(root) ?: continue
                val ok = target.performAction(AccessibilityNodeInfo.ACTION_PASTE)
                Log.i(TAG, "pasteInImeWindow: cls=${target.className} paste=$ok")
                if (ok) return true
            }
            Log.i(TAG, "pasteInImeWindow: no_editable_in_ime_window windows=${wins.size}")
            // 失败即打窗口树快照：不同输入法窗口结构差异大，靠事实排查而不是猜
            dumpWindowsInternal("paste_fail")
            false
        } catch (e: Exception) {
            Log.w(TAG, "pasteInImeWindow 失败: ${e.javaClass.simpleName}")
            false
        }
    }

    /**
     * 诊断用：打印窗口列表与每个窗口的可读节点（只打 class/text/editable，不落盘）。
     *
     * 目的（2026-11-26）：确认「输入法窗口里到底有没有可编辑节点」——程序化粘贴
     * （ACTION_PASTE）成不成立，全看这一步的事实，不靠猜。
     */
    private fun dumpWindowsInternal(tag: String) {
        runCatching {
            val wins = windows
            Log.i(TAG, "WINDOW_DUMP tag=$tag windows=${wins?.size ?: -1}")
            wins?.forEachIndexed { i, w ->
                val root = w.root
                Log.i(
                    TAG,
                    "WINDOW_DUMP[$i] type=${w.type} layer=${w.layer} pkg=${root?.packageName} " +
                        "active=${w.isActive} focused=${w.isFocused} root=${root?.className} " +
                        "children=${root?.childCount ?: -1}",
                )
                root?.let { r ->
                    var printed = 0
                    val q = ArrayDeque<Pair<AccessibilityNodeInfo, Int>>()
                    q.add(r to 0)
                    while (q.isNotEmpty() && printed < 25) {
                        val (n, d) = q.removeFirst()
                        val t = n.text?.toString()?.take(24).orEmpty()
                        val rb = android.graphics.Rect()
                        n.getBoundsInScreen(rb)
                        Log.i(
                            TAG,
                            "WINDOW_NODE[$i] d=$d cls=${n.className} editable=${n.isEditable} " +
                                "focus=${n.isFocused} text=$t b=${rb.left},${rb.top},${rb.right},${rb.bottom}",
                        )
                        printed++
                        if (d < 6) for (c in 0 until n.childCount) n.getChild(c)?.let { q.add(it to d + 1) }
                    }
                }
            }
        }.onFailure { Log.w(TAG, "dumpWindowsInternal 失败: ${it.javaClass.simpleName}") }
    }

    /** 广度优先找第一个可编辑节点（深度上限 12，避免大树立面遍历拖慢主线程）。 */    private fun findEditable(root: AccessibilityNodeInfo): AccessibilityNodeInfo? {
        val queue = ArrayDeque<Pair<AccessibilityNodeInfo, Int>>()
        queue.add(root to 0)
        while (queue.isNotEmpty()) {
            val (n, d) = queue.removeFirst()
            if (n.isEditable) return n
            if (d >= 12) continue
            for (i in 0 until n.childCount) {
                val c = n.getChild(i) ?: continue
                queue.add(c to d + 1)
            }
        }
        return null
    }

    /** 结果统一投递主线程（与投影后端行为一致，handleScreenshot 无需关心线程）。 */
    private val mainHandler = Handler(Looper.getMainLooper())

    override fun onAccessibilityEvent(event: AccessibilityEvent?) {
        // 2026-10-23：从「空实现」改为**只读窗口切换事件里的包名**，作为前台应用的可靠信号。
        // 背景：UsageStats 在本机型频繁假阴性（对局中判成「非游戏前台」⇒ 战斗浮窗被抑制，
        // 实机迟到 2~3 回合）。无障碍 TYPE_WINDOW_STATE_CHANGED 带 packageName，是系统级
        // 权威信号，且本服务本就为截屏常驻（不新增权限）。
        // 隐私边界不变：只取事件包名做「是否目标游戏」判定，不读任何界面内容。
        if (event?.eventType != AccessibilityEvent.TYPE_WINDOW_STATE_CHANGED) return
        val pkg = event.packageName?.toString()?.takeIf { it.isNotBlank() } ?: return
        ForegroundSignal.onWindowPackage(pkg)
    }

    override fun onInterrupt() = Unit

    override fun onServiceConnected() {
        super.onServiceConnected()
        instance = this
        Log.i(TAG, "无障碍截屏服务已连接（canTakeScreenshot 生效）")
    }

    override fun onUnbind(intent: android.content.Intent?): Boolean {
        if (instance === this) instance = null
        Log.i(TAG, "无障碍截屏服务已断开")
        return super.onUnbind(intent)
    }

    // ── 手势注入（开发者模式 · 排行采集用）──────────────────────────────────

    private fun dispatchTap(x: Float, y: Float, callback: ((Boolean) -> Unit)?): Boolean {
        val path = Path().apply { moveTo(x, y) }
        val gesture = GestureDescription.Builder()
            .addStroke(GestureDescription.StrokeDescription(path, 0L, 60L))
            .build()
        return dispatch(gesture, callback)
    }

    private fun dispatchSwipe(
        x1: Float,
        y1: Float,
        x2: Float,
        y2: Float,
        durationMs: Long,
        callback: ((Boolean) -> Unit)?,
    ): Boolean {
        val path = Path().apply {
            moveTo(x1, y1)
            lineTo(x2, y2)
        }
        val gesture = GestureDescription.Builder()
            .addStroke(GestureDescription.StrokeDescription(path, 0L, durationMs.coerceAtLeast(50L)))
            .build()
        return dispatch(gesture, callback)
    }

    private fun dispatch(gesture: GestureDescription, callback: ((Boolean) -> Unit)?): Boolean {
        val ok = runCatching {
            dispatchGesture(gesture, object : GestureResultCallback() {
                override fun onCompleted(gestureDescription: GestureDescription?) {
                    callback?.invoke(true)
                }

                override fun onCancelled(gestureDescription: GestureDescription?) {
                    callback?.invoke(false)
                }
            }, mainHandler)
        }.getOrElse {
            Log.w(TAG, "dispatchGesture 失败: ${it.message}")
            false
        }
        if (!ok) callback?.invoke(false)
        return ok
    }

    override fun onDestroy() {
        if (instance === this) instance = null
        executor.shutdown()
        super.onDestroy()
    }

    /**
     * 执行一次 takeScreenshot 并把 HardwareBuffer 帧转为**软件位图**。
     *
     * 必须拷贝为 ARGB_8888 软件 Bitmap：wrapHardwareBuffer 得到的是硬件位图，
     * 后续 OCR / Rust FFI 识别与 PNG 落盘都需要 CPU 可读像素。
     *
     * 注：使用带 displayId 的三参重载（部分 compileSdk 下仅此变体可见），
     * 固定抓默认屏（手机单屏场景）。
     */
    private fun capture(callback: (Bitmap?) -> Unit): Boolean {
        return try {
            val displayId = android.view.Display.DEFAULT_DISPLAY
            takeScreenshot(displayId, executor, object : TakeScreenshotCallback {
                override fun onSuccess(result: ScreenshotResult) {
                    var bitmap: Bitmap? = null
                    try {
                        val hw = Bitmap.wrapHardwareBuffer(result.hardwareBuffer, result.colorSpace)
                        bitmap = hw?.copy(Bitmap.Config.ARGB_8888, false)
                        hw?.recycle()
                    } catch (e: Exception) {
                        Log.e(TAG, "帧转换异常: ${e.javaClass.simpleName}: ${e.message}")
                        bitmap = null
                    } finally {
                        // Buffer 在 Bitmap 创建完成后即可关闭（官方约定）
                        result.hardwareBuffer.close()
                    }
                    val normalized = normalizeToLandscape(bitmap, DEBUG_DUMP_ROTATED)
                    mainHandler.post { callback(normalized) }
                }

                override fun onFailure(errorCode: Int) {
                    Log.e(TAG, "takeScreenshot 失败 errorCode=$errorCode")
                    mainHandler.post { callback(null) }
                }
            })
            // 框架方法 void：调用未抛异常即视为请求已受理（结果异步回调）
            true
        } catch (e: Exception) {
            // 未开 canTakeScreenshot 配置 / API 差异等极端情况，不向上抛
            Log.e(TAG, "takeScreenshot 异常: ${e.javaClass.simpleName}: ${e.message}")
            false
        }
    }

    /**
     * 方向归一化：把无障碍截屏帧旋转到横屏标定空间（长边 2670x1200）。
     *
     * 背景（2026-09-05 真机定位）：[AccessibilityService.takeScreenshot] 返回的是**物理面板
     * 原始方向**的帧。对局期间面板呈竖屏态（rotation 0，1200x2670），而标定文件
     * regions_mobile_2_33(2670x1200).json 声明 screen_orientation=landscape；
     * [toCalibRect] 无方向归一化，直接把横屏 ratios 乘到竖屏 width/height 上
     * → start_lineup_confirme 从 243x73 变成 109x164 → OCR 读不到「确认首发」
     * → Pass1 恒 unknown → Pass2 不执行 → 随机槽检测（黑底白问号）从未触发。
     *
     * 实现效果：把任何「宽 < 高」的竖屏帧顺时针旋转 90°，产出「宽 > 高」的横屏帧，
     * 使下游 [toCalibRect] / screenX / screenY 与标定方向完全一致，**无需重新标定**。
     * 已为横屏的帧原样返回；null 透传。
     *
     * @return 归一化后的 Bitmap（可能是原引用，也可能为新旋转副本；原引用已释放）
     */
    private fun normalizeToLandscape(src: Bitmap?, dump: Boolean): Bitmap? {
        if (src == null) return null
        if (dump) dumpRawFrame(src)
        if (src.width >= src.height) {
            Log.i(TAG, "帧已是横屏 ${src.width}x${src.height}，无需旋转")
            return src
        }
        val matrix = Matrix().apply { postRotate(90f) }
        val rotated = Bitmap.createBitmap(src, 0, 0, src.width, src.height, matrix, true)
        Log.i(TAG, "方向归一化: ${src.width}x${src.height} → ${rotated.width}x${rotated.height}（竖屏顺时针旋转90°到横屏标定空间）")
        if (rotated !== src) src.recycle()
        if (dump) dumpRotatedFrame(rotated)
        return rotated
    }

    /**
     * A4：调试帧目录有界——只保留最新 [MAX_DEBUG_DUMP_FILES] 张，写新帧前先删最旧。
     * 仅 `DEBUG_DUMP_ROTATED=true` 路径调用；失败不阻断截图。
     */
    private fun pruneDebugDumps(dir: java.io.File, prefix: String) {
        runCatching {
            val files = dir.listFiles { f -> f.isFile && f.name.startsWith(prefix) && f.name.endsWith(".png") }
                ?.sortedBy { it.lastModified() }
                ?: return
            if (files.size <= MAX_DEBUG_DUMP_FILES) return
            files.take(files.size - MAX_DEBUG_DUMP_FILES).forEach { it.delete() }
        }
    }

    /** 把原始截屏帧转储 PNG（仅 DEBUG_DUMP_ROTATED=true 时调用；用于与旋转后帧方向对照）。 */
    private fun dumpRawFrame(raw: Bitmap?) {
        if (raw == null) return
        val dir = getExternalFilesDir(null) ?: cacheDir
        val file = java.io.File(dir, "raw_frame_${System.currentTimeMillis()}.png")
        try {
            pruneDebugDumps(dir, "raw_frame_")
            java.io.FileOutputStream(file).use { raw.compress(Bitmap.CompressFormat.PNG, 100, it) }
            Log.i(TAG, "转储原始帧: ${file.absolutePath}")
        } catch (e: Exception) {
            Log.e(TAG, "转储原始帧失败: ${e.javaClass.simpleName}: ${e.message}")
        }
    }

    /** 把方向归一化后的帧转储 PNG（仅 DEBUG_DUMP_ROTATED=true 时调用；验证方向用）。 */
    private fun dumpRotatedFrame(normalized: Bitmap?) {
        if (normalized == null) return
        val dir = getExternalFilesDir(null) ?: cacheDir
        val file = java.io.File(dir, "rotated_norm_${System.currentTimeMillis()}.png")
        try {
            pruneDebugDumps(dir, "rotated_norm_")
            java.io.FileOutputStream(file).use { normalized.compress(Bitmap.CompressFormat.PNG, 100, it) }
            Log.i(TAG, "转储方向归一化帧: ${file.absolutePath}")
        } catch (e: Exception) {
            Log.e(TAG, "转储方向归一化帧失败: ${e.javaClass.simpleName}: ${e.message}")
        }
    }
}
