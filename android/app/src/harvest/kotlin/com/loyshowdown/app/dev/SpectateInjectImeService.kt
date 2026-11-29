package com.loyshowdown.app.dev

import android.graphics.Color
import android.inputmethodservice.InputMethodService
import android.os.Handler
import android.os.Looper
import android.util.Log
import android.view.Gravity
import android.view.KeyEvent
import android.view.View
import android.view.ViewGroup
import android.view.inputmethod.EditorInfo
import android.widget.LinearLayout
import android.widget.TextView

/**
 * 观战采集 · **设备内**文本注入输入法（ADR-411 M1b+，仅 harvest 源集）。
 *
 * 存在理由（用户 2026-11-26 口径：**脚本必须自己跑，不能靠人/编排器盯着注入**）：
 * 游戏搜索框不是无障碍节点（`uiautomator dump` 只有 3 个 Surface 节点，`ACTION_SET_TEXT`
 * 永远不生效），但它是标准 EditText；而**只有输入法能往被聚焦的输入框写文本**。
 * 所以本包自带一个输入法：待注入文本由 [SpectateCollectService] 写进 prefs，
 * 输入框一获得焦点，本服务在 [onStartInput] 里 `commitText` 写入。
 *
 * 关键实测（2026-11-26，改写前踩过的两个坑）：
 * 1. **必须关掉全屏提取模式**（[onEvaluateFullscreenMode] = false）。讯飞在横屏小输入框上会
 *    进 extract 模式（白色提取条），文本落在提取框里；点「搜索」时提取会话结束、文本被丢弃
 *    ⇒ 表现为「输入看得见、但搜索是空查询」。关掉 extract 后 commitText 直接落到游戏输入框。
 * 2. **运行期无法切换输入法**：`enabled_input_methods` / `default_input_method` 属系统白名单
 *    键，应用即便持有 WRITE_SECURE_SETTINGS 也会被 SettingsProvider 拒绝（SecurityException）
 *    ⇒ 只能在装机时用 `adb shell ime set com.loyshowdown.app/.dev.SpectateInjectImeService`
 *    一次性选定（写进本文件上方注释与 ADR-411）。
 *
 * 因此本输入法**带一个最小键盘**（数字 + 字母 + 退格 + 空格 + 回车）：装成默认输入法后，
 * 人工登录/打字仍然可用，不会把设备变成「没有键盘」的状态。
 */
class SpectateInjectImeService : InputMethodService() {

    private val handler = Handler(Looper.getMainLooper())
    private var attempts = 0

    override fun onCreate() {
        super.onCreate()
        SpectateImeBridge.bind(this)
    }

    override fun onDestroy() {
        SpectateImeBridge.unbind(this)
        super.onDestroy()
    }

    /**
     * **同步写入当前焦点输入框**（同进程直调，见 [SpectateImeBridge]）。
     *
     * 与 [onStartInput] 那套「预先写 prefs、等聚焦时提交」互补：
     * 采集流程是「先点输入框取焦 → 再决定要写什么」，那时 onStartInput 已经过去了，
     * 只能由采集服务直接让本服务往当前 InputConnection 写。
     */
    fun commitNow(text: String): Boolean {
        val ic = currentInputConnection ?: return false
        return runCatching { ic.commitText(text, 1) }.getOrDefault(false)
    }

    /** 键盘只在需要时显示（有键盘视图 ⇒ 人工可用；不隐藏成「无键盘 IME」）。 */
    override fun onEvaluateInputViewShown(): Boolean = true

    /** **禁止全屏提取模式**（见类注释第 1 条）：commitText 直接写给游戏输入框。 */
    override fun onEvaluateFullscreenMode(): Boolean = false

    override fun onCreateInputView(): View {
        val root = LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL
            setBackgroundColor(Color.parseColor("#F01E1E1E"))
            setPadding(8, 8, 8, 8)
        }
        val rows = listOf(
            listOf("1", "2", "3", "4", "5", "6", "7", "8", "9", "0"),
            listOf("Q", "W", "E", "R", "T", "Y", "U", "I", "O", "P"),
            listOf("A", "S", "D", "F", "G", "H", "J", "K", "L"),
            listOf("Z", "X", "C", "V", "B", "N", "M", "⌫"),
        )
        for (row in rows) root.addView(keyRow(row))
        root.addView(keyRow(listOf("空格", "↵")))
        return root
    }

    private fun keyRow(keys: List<String>): LinearLayout {
        val row = LinearLayout(this).apply {
            orientation = LinearLayout.HORIZONTAL
            layoutParams = LinearLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT,
                0,
                1f,
            )
            gravity = Gravity.CENTER
        }
        for (k in keys) {
            val tv = TextView(this).apply {
                text = k
                gravity = Gravity.CENTER
                setTextColor(Color.WHITE)
                textSize = 18f
                setBackgroundColor(Color.parseColor("#33FFFFFF"))
                layoutParams = LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.MATCH_PARENT, 1f)
                    .apply { setMargins(4, 4, 4, 4) }
                setOnClickListener { onKey(k) }
            }
            row.addView(tv)
        }
        return row
    }

    /** 人工按键：走 InputConnection（与自动注入同一条通道，行为一致）。 */
    private fun onKey(k: String) {
        val ic = currentInputConnection ?: return
        when (k) {
            "⌫" -> ic.deleteSurroundingText(1, 0)
            "空格" -> ic.commitText(" ", 1)
            "↵" -> {
                ic.sendKeyEvent(KeyEvent(KeyEvent.ACTION_DOWN, KeyEvent.KEYCODE_ENTER))
                ic.sendKeyEvent(KeyEvent(KeyEvent.ACTION_UP, KeyEvent.KEYCODE_ENTER))
            }
            else -> ic.commitText(k, 1)
        }
    }

    override fun onStartInput(attribute: EditorInfo?, restarting: Boolean) {
        super.onStartInput(attribute, restarting)
        val prefs = getSharedPreferences(PREFS, MODE_PRIVATE)
        val text = prefs.getString(KEY_TEXT, null)
        if (text.isNullOrEmpty()) return
        // 立刻消费掉：避免同一次 run 里第二次 onStartInput 把同一串写两遍（历史上真拼成过
        // `10764961076496`）。写失败由 commit() 内部重试兜底。
        prefs.edit().remove(KEY_TEXT).apply()
        attempts = 0
        handler.postDelayed({ commit(text) }, COMMIT_DELAY_MS)
    }

    private fun commit(text: String) {
        val ic = currentInputConnection
        if (ic == null) {
            attempts++
            if (attempts <= MAX_COMMIT_ATTEMPTS) {
                handler.postDelayed({ commit(text) }, RETRY_DELAY_MS)
            } else {
                Log.i(TAG, "STATE IME_COMMIT text=$text ok=false reason=no_connection")
            }
            return
        }
        val ok = runCatching { ic.commitText(text, 1) }.getOrDefault(false)
        Log.i(TAG, "STATE IME_COMMIT text=$text ok=$ok attempt=${attempts + 1}")
        attempts = 0
    }

    companion object {
        const val PREFS = "spectate_inject"
        const val KEY_TEXT = "pending_text"
        /** 切走前的系统默认输入法（崩溃/被杀后由采集服务据此恢复，别把设备留在无键盘状态）。 */
        const val KEY_PREV_IME = "prev_ime"
        private const val TAG = "LoySpectateCollect"
        private const val COMMIT_DELAY_MS = 350L
        private const val RETRY_DELAY_MS = 400L
        private const val MAX_COMMIT_ATTEMPTS = 4
    }
}

/**
 * 采集服务 ↔ 注入输入法的**同进程**直连桥。
 *
 * 用途：输入框已聚焦、IME 会话已建立时，让采集服务直接指挥本输入法把文本写进当前
 * `InputConnection`（不需要「写 prefs → 等下一次 onStartInput」那一跳，也就不需要把输入框
 * 失焦再取焦一次）。输入法未被选中/未绑定时 [ok] 为 false，上层继续走剪贴板兜底。
 */
object SpectateImeBridge {
    @Volatile private var service: SpectateInjectImeService? = null

    fun bind(s: SpectateInjectImeService) {
        service = s
    }

    fun unbind(s: SpectateInjectImeService) {
        if (service === s) service = null
    }

    /** 是否已绑定（本进程内输入法服务活着）。 */
    fun alive(): Boolean = service != null

    /** 往当前焦点输入框写文本；未绑定/无连接一律 false。 */
    fun commit(text: String): Boolean = service?.commitNow(text) ?: false
}
