package com.loyshowdown.app.overlay

import com.loyshowdown.app.R
import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.content.IntentFilter
import android.graphics.PixelFormat
import android.os.Build
import android.util.Log
import android.view.Gravity
import android.view.MotionEvent
import android.view.View
import android.view.WindowManager
import android.view.inputmethod.InputMethodManager
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import androidx.compose.ui.platform.ComposeView
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.LifecycleOwner
import androidx.lifecycle.LifecycleRegistry
import androidx.lifecycle.setViewTreeLifecycleOwner
import androidx.savedstate.SavedStateRegistry
import androidx.savedstate.SavedStateRegistryController
import androidx.savedstate.SavedStateRegistryOwner
import androidx.savedstate.setViewTreeSavedStateRegistryOwner
import com.loyshowdown.app.capture.ProtocolCaptureProbe
import com.loyshowdown.app.capture.ProtocolSessionPhase
import com.loyshowdown.app.capture.ProtocolSessionState
import com.loyshowdown.app.theme.AppThemeProvider
import com.loyshowdown.core.ui.theme.LoyShowdownTheme

/**
 * 悬浮窗窗口 — 将内容渲染到系统 Overlay（2026-08-23 架构一致性重做）。
 *
 * 实际实现效果：
 * - TYPE_APPLICATION_OVERLAY 窗口，显示在游戏之上；宽 ≤ 40% 屏宽
 * - 位置：记忆用户最后拖放位置（SharedPreferences 持久化），首次无记忆时默认贴右上角；
 *   展开/收起/只读态一律不自动贴边（2026-09-03 用户要求，收起态不再贴右停靠）
 * - 渲染：以 [ComposeView] 作为窗口根 View，内部复用项目 Compose 体系
 *   [LoyShowdownTheme] + 设计令牌 [BattleOverlayPanel]，彻底消除旧原生 View
 *   硬编码配色与「原生 View / Compose」双渲染体系割裂（L1-007/008、L2-018）；
 * - 尺寸用**真实屏幕尺寸**（currentWindowMetrics / getRealMetrics）；
 * - 拖拽：ComposeView 顶部条带内接管触摸（native OnTouchListener，第 [BAND_DP]dp 区域），
 *   其余区域透传给 Compose 渲染；
 * - 生命周期桥：show/hide/applyMode/render 由 [FloatingBallService] 调用；
 * - 冻结机制：窗口不可见时移除 View（hide 释放资源）。
 */
/** 悬浮窗窗口显示模式。 */
enum class OverlayWindowMode { EXPANDED, COLLAPSED, INACTIVE }

class BattleOverlayWindow(private val context: Context) {

    /**
     * 面板证据记录器（L1.7）：每回合记录「喂给面板的技能面」与「协议逐只携带面」，
     * 供 `acceptance_score/v1` 的 A2/A3 评分。只测装配链，不冒充渲染事实
     * （输出 `uiInstrumented=false`，A1/A1b/A6 由 UI 插桩后另开）。
     */
    private val evidenceRecorder = PanelEvidenceRecorder()

    /**
     * 合并后的面板状态回调（**与面板自身渲染同一份**）。
     *
     * 为什么要有它：`protocolActiveMy/Enemy`、`panelGaps`、`protocolTurn` 等是
     * `render()` 内部从 `ProtocolCaptureProbe` 合并进 state 的（见下方 `merged`），
     * 服务层传进来的 `state` 并不含这些字段。HUD 若直接吃原始 state，出战位恒 null
     * （实机 2026-11-09 复现：`actMy=null` 而面板正常）。
     * 故按「单一真相」把合并结果回调出去，HUD 消费同一份，禁止各自再算一遍。
     */
    var onMergedState: ((OverlayState) -> Unit)? = null
    private var lastEmittedMerged: OverlayState? = null

    /** 出战位诊断节流（按协议回合号，每回合一条）。 */
    private var diagActiveTurn: Int = Int.MIN_VALUE

    /** 已落盘的纪元（防同一局结算被重复写盘）。 */
    private var evidenceFlushedEpoch: Long = -1L
    /** 上次写盘时的回合号（每 +5 回合刷新一次；换局由 epoch 处理）。 */
    private var evidenceFlushedTurn: Int = 0

    companion object {
        private const val TAG = "LoyFloating"

        /** 悬浮窗宽度占屏宽比例（右侧竖向停靠）。
         *
         *  2026-08-30 依据标定区域收窄：battle 场景右侧标定区（右名字 0.69~1.0、
         *  右技能/宠物 ≈0.82~0.90），40% 宽贴右会盖住右侧识别区，战斗中点击悬浮球又走
         *  「结束对局」分支（非识别），但收窄仍能降低对战主画面的整体遮挡；收起态 5-tab
         *  条也按此宽度渲染（0.36×屏宽够容纳 5 个 tab，> 最小收起宽度 72dp）。 */
        private const val WIDTH_RATIO = 0.36

        /**
         * 底部全宽 sheet 高度占屏比（ADR-206 D8 · B3）。
         *
         * 0.78 = 横屏手机（≈393dp 高）下刚好容纳「标题条 36 + 双方头像 2 行 +
         * 7 格技能区 3 行 + tab 条 40」，再低会把技能格挤出可视区。
         */
        /**
         * 展开态高度占屏比（ADR-206 D8 · B3；2026-11-04 用户反馈「太扁」再调）。
         *
         * 历史：0.78（吃 4/5 屏，用户嫌大）→ 0.52（嫌小：横屏下 1602×624 = 2.6:1，
         * 成了横条，与 Windows 384dp 固定宽竖长条差 4 倍方向）→ 现 0.68。
         * 配合宽度 0.45：1200×816（1.47:1），且面板体落 y 8%~76%
         * （顶部血条 ≤12%、底部按钮 ≥78% 仍不遮）。
         */
        private const val SHEET_HEIGHT_RATIO = 0.68

                // 居中浮层宽度比例（2026-11-03 二轮「还是太宽」→ 0.60；2026-11-04 三轮「太扁」→ 0.45）：
                // 展开态宽 = 屏宽 × 0.45。横屏 2670 屏宽下 ≈ 1200px，左右各留 ~27% 给游戏。
                private const val FLOATING_WIDTH_RATIO = 0.45f

        /**
         * 居中浮层底边间距（占横屏短边）：gravity=BOTTOM 下 y = 该间距，
         * 面板体落 y 24%~76%——顶部血条（≤12%）与底部按钮（≥78%）均不遮。
         */
        private const val FLOATING_BOTTOM_GAP_RATIO = 0.24f

        /** sheet 左右留白（dp）：留白在窗口矩形外 ⇒ 触摸放行给游戏，不吞侧边操作。 */
        private const val SHEET_MARGIN_DP = 8

        /** 顶部标题条高度（dp）：也是拖拽条带/点击收起命中区域高度（ADR-266 D4：36→44）。 */
        private const val HEADER_HEIGHT_DP = 44

        /** 收起态 5-tab 条高度（dp）：与 [BattleOverlayPanel.TabBar] 高度对齐；收起态整体高度 = 标题条 + tab 条。 */
        private const val TAB_BAR_HEIGHT_DP = 40

        /** 收起态悬浮条：宽度 = 40% 屏宽（容纳 5 个 tab），高度 = 标题条 + tab 条（2026-08-28 5-tab 重构）。 */
        private const val COLLAPSED_MIN_WIDTH_DP = 72

        /** 顶部标题条/拖拽条带高度（dp）：即点击收起/展开命中区域高度。 */
        private const val BAND_DP = HEADER_HEIGHT_DP

        /** 拖拽移动阈值（px），低于此值视为点击不触发拖动。 */
        private const val CLICK_THRESHOLD_PX = 8

        /**
         * 标题条右端「动作钮保留区」宽度（dp，ADR-266 D2）。
         *
         * 该区不参与拖拽/折叠切换，触摸直通 Compose（常规两枚 + 观战态第三枚的实际占用
         * ≈ 34+44+44+间距 12+左右内边距 24 ≈ 158dp，取 160 留余量）。改按钮数量/尺寸时必须同步。
         */
        private const val HEADER_ACTIONS_RESERVED_DP = 160

        /** 拖拽位置记忆 SharedPreferences（键见 [loadSavedPosition]）。 */
        /** 三页 IA 的页名（埋点用；与面板 TabLabels 同序——禁止单边增删）。 */
        /** B 形态（三页）区名。 */
        private val PAGE_NAMES_B = listOf("inference", "speed", "advice")

        /**
         * A 形态（五区）区名（ADR-266 修订）：旧实现只有三页名表，A 形态点「回合动态/血能」
         * （tab 3/4）落到 `getOrElse` 兜底 → 埋点把两区记成 `collapsed`（实机 2026-11-04）。
         */
        private val PAGE_NAMES_A = listOf("mySkills", "enemySkills", "advice", "turnlog", "field")

        private const val PREFS_NAME = "floating_overlay"
        private const val KEY_WINDOW_X = "window_x"
        private const val KEY_WINDOW_Y = "window_y"

        /** ADR-266 D1：上次浏览的区（与 Windows `ACTIVE_SECTION_KEY` 同语义）。 */
        private const val KEY_ACTIVE_SECTION = "active_section"

        /**
         * 2026-12-24 反馈引导批：战斗面板「反馈」首启引导条的一次性标记
         * （与 Windows `REPORT_HINT_KEY` 同语义——关闭时才写，没看到不算看过）。
         */
        private const val KEY_FEEDBACK_HINT_DONE = "feedback_hint_done_v1"
    }

    /** 当前应处模式（未显示时也记录，show 时立即应用）。 */
    private var pendingMode = OverlayWindowMode.EXPANDED

    /** EXPANDED 态高度快照（show 时记录；从 COLLAPSED 切回展开时恢复）。 */
    private var expandedHeightPx = 0

    /** 窗口当前左上角坐标。 */
    private var windowX = 0
    private var windowY = 0

    /** 上次拖拽落点（null = 尚无记忆，走默认右上角）。 */
    private fun loadSavedPosition(): Pair<Int, Int>? {
        val prefs = context.getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE)
        if (!prefs.contains(KEY_WINDOW_X) || !prefs.contains(KEY_WINDOW_Y)) return null
        return prefs.getInt(KEY_WINDOW_X, 0) to prefs.getInt(KEY_WINDOW_Y, 0)
    }

    // ── ADR-266 D1：分区选择记忆（跨重启；新局只重置展开不重置页）──

    /**
     * 读取上次浏览的区（0..区数-1）；无记忆/越界 ⇒ 0。
     *
     * 与 Windows `ACTIVE_SECTION_KEY`（localStorage）同语义：收起不覆盖、新局不清除。
     */
    private fun loadSavedSection(): Int {
        val prefs = context.getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE)
        val saved = prefs.getInt(KEY_ACTIVE_SECTION, 0)
        // 区号语义域随形态变化（A=0..4 / B=0..2）：越界一律钳到该形态最后一区。
        val max = if (panelFormHolder.value == "b") 2 else 4
        return saved.coerceIn(0, max)
    }

    /** 记住用户点开的区（只在 `tab >= 0` 时写；收起 -1 不写）。 */
    private fun saveSection(index: Int) {
        if (index < 0) return
        try {
            context.getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE)
                .edit()
                .putInt(KEY_ACTIVE_SECTION, index)
                .apply()
        } catch (_: Exception) {
        }
    }

    /** 持久化拖拽落点（ACTION_UP 且确实拖动过才保存）。 */
    private fun savePosition(x: Int, y: Int) {
        try {
            context.getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE)
                .edit()
                .putInt(KEY_WINDOW_X, x)
                .putInt(KEY_WINDOW_Y, y)
                .apply()
        } catch (_: Exception) {
        }
    }

    private val windowManager =
        context.getSystemService(Context.WINDOW_SERVICE) as WindowManager

    /** ComposeView 根视图（为 null 表示未显示/未创建）。 */
    private var composeView: ComposeView? = null

    /** 浮窗名字（顶部条带标签展示；多浮窗并存时区分身份，2026-08-27 用户要求）。 */
    var windowTitle: String = context.getString(R.string.overlay_title_default)

    /** 窗口根视图（FrameLayout 包 ComposeView + 名字标签）；WLP 尺寸/更新/移除均以它为准。 */
    private var windowHost: android.view.ViewGroup? = null

    /** 屏幕方向变化广播接收器。 */
    private var configReceiver: BroadcastReceiver? = null

    /** 实时快照状态（Compose 订阅渲染；render 时更新触发重组）。 */
    private var stateHolder = mutableStateOf(OverlayState.Empty)

    /** AI 推荐动作（由 FloatingBallService 设置）。 */
    private var aiRecommendationHolder = mutableStateOf<FloatingBattleEngineManager.AiRecommendation?>(null)

    /** 军师五区块建议（M2 2-1，由 FloatingBallService 设置）。 */
    private var aiAdviceHolder = mutableStateOf<com.loyshowdown.feature.battleui.AdviceUi?>(null)

    /** 引擎是否活跃（true = 交互模式；false = 只读模式）。 */
    private var isEngineActiveHolder = mutableStateOf(false)

    /** 收起态（true = COLLAPSED；由 applyMode/toggle 更新，触发重组）。 */
    private var collapsedHolder = mutableStateOf(false)

    /** 当前激活 tab（-1 = 全部收起/折叠态；0-4 = 对应 tab 内容/展开态）。5-tab 重构（2026-08-28）：tab 条即折叠/展开交互。 */
    private var activeTabHolder = mutableStateOf(-1)

    // ── ADR-266 D3：宠位聚焦（纯视图态；null = 跟随场上）──
    //
    // 语义对齐 Windows `pinnedEnemySlot`（ADR-118 §2.1 / ADR-132 L5）：
    // 点队伍行 = 钉选该只看它的技能面；再点同只 = 回到跟随场上；阵亡自动回落
    // （ADR-351 P3 B10：回落裁决已下沉 Rust `resolve_focus`，窗口经快照 focus 同步）。
    // **不写引擎、不写协议真值**——出战位真值 = 快照 `displayCurrent`（Rust 单源）。
    private var focusMySlotHolder = mutableStateOf<Int?>(null)
    private var focusEnemySlotHolder = mutableStateOf<Int?>(null)

    /** 面板头动作回调（ADR-266 D2）：由 FloatingBallService 接线（形态写设置单源 / 反馈上报）。 */
    var onTogglePanelForm: (() -> Unit)? = null
    var onReportIssue: (() -> Unit)? = null

    // ── 2026-12-24 反馈引导批（对齐 Windows 参照实现；浮窗禁 Dialog → 面板内联）──

    /** 首启引导条可见态：构造时读一次性标记（没看过 = true；关闭时写 prefs，下次不再出）。 */
    private val feedbackHintHolder = mutableStateOf(readFeedbackHintEnabled())

    /** 局末「补充描述」卡片可见态（SETTLE 且本局点过反馈时由服务层置位；提交/跳过后复位）。 */
    private val feedbackPromptHolder = mutableStateOf(false)

    /** 局末补充卡片提交（tags + note；两者皆空 = 跳过）——由服务层上传并收场。 */
    var onFeedbackNoteSubmit: ((tags: List<String>, note: String) -> Unit)? = null

    /** 读一次性引导标记（prefs 不可用时视为未看过，宁可多提示一次）。 */
    private fun readFeedbackHintEnabled(): Boolean = try {
        !context.getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE)
            .getBoolean(KEY_FEEDBACK_HINT_DONE, false)
    } catch (_: Exception) {
        true
    }

    /** 用户关掉引导条：写一次性标记 + 隐藏。 */
    fun dismissFeedbackHint() {
        feedbackHintHolder.value = false
        try {
            context.getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE)
                .edit()
                .putBoolean(KEY_FEEDBACK_HINT_DONE, true)
                .apply()
        } catch (_: Exception) {
        }
    }

    /**
     * 局末弹「补充描述」卡片（服务层在协议结算且本局点过反馈时调用）。
     * 状态读写可能来自 Main 之外的协程（protocolPanelScope），统一 post 到主线程。
     */
    fun showFeedbackPrompt() {
        android.os.Handler(android.os.Looper.getMainLooper()).post {
            feedbackPromptHolder.value = true
        }
    }

    /** 收掉局末补充卡片（提交/跳过/新局边界/收场漏斗）。 */
    fun dismissFeedbackPrompt() {
        android.os.Handler(android.os.Looper.getMainLooper()).post {
            feedbackPromptHolder.value = false
        }
    }

    // ── ADR-414 AD-3（二轮修订，2026-11-26）：**模式判定稳定化**（取代 ADR-268 面板人工仲裁）──
    //
    // 判定全靠既有协议事实单源（`ProtocolCaptureProbe` 的 starterSeen / lockInSeen / roundNo /
    // viewMode），本类只持有「本局粘滞 + 单向升格」的记忆——面板内不再有人工锁定入口
    // （三砍③）；诊断侧若要人工修正，仍走 `ProtocolCaptureProbe.setViewModeOverride` 单源。
    private val battleViewMode = BattleViewModeMachine()

    /** 上一次落定模式（仅日志去重用；ADR-414 AD-3 第 5 条「判定可复核」的客户端留痕）。 */
    private var lastLoggedViewMode: String? = null

    /** 渲染去重（ADR-266 D5）：上一拍输入快照 + 协议探针签名。 */
    private var lastRenderedState: OverlayState? = null
    private var lastRenderedProbeSig: String? = null

    /** 自动记录模式（true = 隐藏操作按钮 + 记录状态指示，实施规范 v1 §5.4）。 */
    private var autoModeHolder = mutableStateOf(false)

    /** 用户操作回调（技能选择/换人/AI确认），由 FloatingBallService 设置。 */
    var onAction: ((String) -> Unit)? = null

    // ── 推断页（ADR-206 D2 · B3）：模型由服务侧异步装配后回灌 ──────────────

    /** 推断页模型（null = 未就绪，面板显示占位）。 */
    private var inferenceModelHolder = mutableStateOf<InferencePageModel?>(null)

    /** 推断页交互态（窗口层持有：跨快照保留方向/焦点/选中/随机范围）。 */
    private var inferenceUiHolder = mutableStateOf(InferenceUiState())

    /** 三场景结果缓存（键 = SkillCell.key）。 */
    private var variantsHolder = mutableStateOf<Map<String, SkillVariantsUi>>(emptyMap())

    // ── 速度线页（ADR-206 D3 · B4）──

    /** 速度线页模型（null = 未就绪）。 */
    private var speedModelHolder = mutableStateOf<SpeedPageModel?>(null)

    /** 速度线交互态（排序/选中/二级窗拖动；跨快照保留）。 */
    private var speedUiHolder = mutableStateOf(SpeedUiState())

    // ── AI 军师页（ADR-206 D4 · B5）──

    /** 军师页模型（null = 未就绪/无建议）。 */
    private var advisorModelHolder = mutableStateOf<AdvisorPageModel?>(null)

    /** 军师文本档（command | analysis；跨快照保留）。 */
    private var advisorModeHolder = mutableStateOf("command")

    /**
     * 面板形态（2026-11-03 P1.4）：`"a"` = 五区单序列（默认，对齐 Windows 发版档）；
     * `"b"` = ADR-206 三页。**只在设置里切**（[OverlaySettings.panelForm] → 服务回灌），
     * 面板内部没有形态混合，也没有第二层「验证」。
     */
    private var panelFormHolder = mutableStateOf("a")

    /** 设置侧回灌面板形态（幂等；值不变不触发重组）。 */
    fun setPanelForm(form: String) {
        val normalized = if (form == "b") "b" else "a"
        if (panelFormHolder.value != normalized) {
            panelFormHolder.value = normalized
            // 两套 IA 的区号语义域不同（A=0..4 / B=0..2）：停在 A 的第 5 区切到 B 会越界
            // ⇒ 正文空白且区条全不高亮（Windows ADR-265 D5 同款问题）。切换即钳制。
            if (normalized == "b" && activeTabHolder.value > 2) {
                activeTabHolder.value = 2
                saveSection(2)
            }
            Log.i(TAG, "[OVW#FORM] 面板形态 → $normalized（展开态区数=${if (normalized == "a") 5 else 3}）")
        }
    }

    fun currentPanelForm(): String = panelFormHolder.value

    /** 模型输入签名（回合/出战位/技能面变化 → 通知服务重建模型）。 */
    private var lastInferenceSig: String? = null

    /** 服务侧回调：模型需要重建（服务去抖后装配并回灌 [renderInference]）。 */
    var onInferenceDirty: ((OverlayState) -> Unit)? = null

    /** 服务侧回调：页浏览（ADR-206 §7 `overlay_page`；服务持有 EventTrackRepository）。 */
    var onPageView: ((page: String, layout: String, ia: String) -> Unit)? = null

    /** 服务侧回调：请求三场景演算（异步，结果经 [renderVariants] 回灌）。 */
    var onRequestVariants: ((InferenceRequestSlot, OverlayState) -> Unit)? = null

    /** 回灌推断页模型（服务侧装配完成后调用）。 */
    fun renderInference(model: InferencePageModel?) {
        if (!isShown) return
        inferenceModelHolder.value = model
    }

    /**
     * 协议出战位变化 ⇒ 推断页焦点槽**回弹到协议真值**（ADR-258 D2 Android 侧 · B38）。
     *
     * 实机 2026-11-03：面板「我方·进攻」显示的是用户手点的宠（焦点槽只随点击变，
     * 默认 0），协议出战位变化从不回弹 ⇒ 技能区/推断跟着手点走而不是跟着场上走。
     * 语义对齐桌面：手动点选 = **临时视图**，协议出战位一变即回弹；
     * 槽位未观测（0）或越界时保持现值（不猜）。
     */
    fun snapInferenceFocusToProtocol(mySlot: Int, enemySlot: Int) {
        if (!isShown) return
        val ui = inferenceUiHolder.value
        val nextMy = if (mySlot in 1..6) mySlot - 1 else ui.mySlot
        val nextEnemy = if (enemySlot in 1..6) enemySlot - 1 else ui.enemySlot
        if (nextMy != ui.mySlot || nextEnemy != ui.enemySlot) {
            inferenceUiHolder.value = ui.copy(mySlot = nextMy, enemySlot = nextEnemy)
        }
    }

    /** 回灌三场景结果（同一技能重复请求以最新为准）。 */
    fun renderVariants(skillKey: String, variants: SkillVariantsUi) {
        if (!isShown) return
        variantsHolder.value = variantsHolder.value + (skillKey to variants)
    }

    /** 回灌 AI 军师页模型（服务侧装配完成后调用）。 */
    fun renderAdvisorPage(model: AdvisorPageModel?) {
        if (!isShown) return
        advisorModelHolder.value = model
    }

    /** 回灌速度线页模型（服务侧装配完成后调用）。 */
    fun renderSpeedPage(model: SpeedPageModel?) {
        if (!isShown) return
        speedModelHolder.value = model
    }

    /** 新局/关局时清空推断页缓存（避免上一局技能格与三场景残留）。 */
    fun resetInference() {
        inferenceModelHolder.value = null
        variantsHolder.value = emptyMap()
        inferenceUiHolder.value = InferenceUiState()
        speedModelHolder.value = null
        speedUiHolder.value = SpeedUiState()
        advisorModelHolder.value = null
        advisorModeHolder.value = "command"
        lastInferenceSig = null
    }

    /** 拖拽状态。 */
    private var dragging = false
    private var initialX = 0
    private var initialY = 0
    private var initialTouchX = 0f
    private var initialTouchY = 0f

    /** 窗口是否显示中。 */
    var isShown: Boolean = false
        private set

    /**
     * ComposeView 挂载所需的宿主 Owner（Service overlay 无 Activity 提供）。
     *
     * 崩溃修复（2026-08-27 两连）：Service 直接 addView 到 WindowManager 的 ComposeView
     * 没有宿主 Owner，Compose 附着时两条校验先后 FATAL 杀死服务进程（悬浮球消失、投影授权
     * 失效形成重授权循环、无障碍被判故障停用）：
     * ① WindowRecomposer 经 ViewTreeLifecycleOwner 找生命周期 → "ViewTreeLifecycleOwner
     *    not found"（已有 LifecycleOwner 补丁覆盖）；
     * ② AndroidComposeView.onAttachedToWindow 的 SavedState 校验 → "Composed into the View
     *    which doesn't propagateViewTreeSavedStateRegistryOwner!"（本补丁补齐）。
     * 两 Owner 必须同时手动提供；窗口存活期间恒 RESUMED，hide 移除视图。
     */
    private val overlayOwners = OverlayHostOwners()

    private class OverlayHostOwners : LifecycleOwner, SavedStateRegistryOwner {
        private val lifecycleRegistry = LifecycleRegistry(this)
        private val savedStateController = SavedStateRegistryController.create(this)

        override val lifecycle: Lifecycle get() = lifecycleRegistry
        override val savedStateRegistry: SavedStateRegistry
            get() = savedStateController.savedStateRegistry

        init {
            savedStateController.performRestore(null)
            lifecycleRegistry.currentState = Lifecycle.State.RESUMED
        }
    }

    /** 显示窗口。 */
    fun show() {
        if (isShown) {
            Log.i(TAG, "[OVW#11] show: 已显示→跳过")
            return
        }
        Log.i(TAG, "[OVW#11] show: 开始")
        val compose = createComposeView()
        composeView = compose

        val (sw, sh) = realScreenSize()
        // 居中浮层（ADR-259，2026-11-02 实机用户圈定）：宽 = (屏宽−留白)×0.78，
        // 高 ≤ 52% 横屏短边；初始尺寸与 applyModeToParams 同一公式（禁止两处口径）。
        val density = context.resources.displayMetrics.density
        val screenW = maxOf(sw, sh)
        val screenH = minOf(sw, sh)
        val winW = ((screenW - 2 * SHEET_MARGIN_DP * density) * FLOATING_WIDTH_RATIO).toInt()
        val initH = (screenH * SHEET_HEIGHT_RATIO).toInt()
            .coerceAtLeast(((BAND_DP + 160) * density).toInt())
        expandedHeightPx = initH
        Log.i(TAG, "[OVW#12] show: 窗口尺寸 w=$winW h=$initH")
        val params = WindowManager.LayoutParams(
            winW,
            initH,
            WindowManager.LayoutParams.TYPE_APPLICATION_OVERLAY,
            WindowManager.LayoutParams.FLAG_NOT_FOCUSABLE,
            PixelFormat.RGBA_8888
        ).apply {
            // gravity 与位置由 applyModeToParams 统一写（BOTTOM|CENTER_HORIZONTAL + 底边间距）。
            gravity = Gravity.BOTTOM or Gravity.CENTER_HORIZONTAL
            x = 0
            y = 0
        }
        // 按当前模式应用触摸/尺寸：EXPANDED/COLLAPSED 可交互，INACTIVE 穿透到底层游戏。
        applyModeToParams(params, pendingMode)
        try {
            // 窗口根 = FrameLayout（ComposeView + 名字标签）：包一层后 ComposeView 自身的
            // layoutParams 不再是 WLP，尺寸/移动/移除必须全部走 [windowHost]。
            val density = context.resources.displayMetrics.density
            val host = android.widget.FrameLayout(context)
            // Owner 必须挂在窗口根视图上：包一层后 WindowRecomposer 从 host 查
            // ViewTreeLifecycleOwner/SavedStateRegistryOwner，只标在 ComposeView 子级
            // 查不到 → 挂载即 FATAL（2026-08-27 真机崩溃修复）。
            host.setViewTreeLifecycleOwner(overlayOwners)
            host.setViewTreeSavedStateRegistryOwner(overlayOwners)
            host.addView(
                compose,
                android.view.ViewGroup.LayoutParams(
                    android.view.ViewGroup.LayoutParams.MATCH_PARENT,
                    android.view.ViewGroup.LayoutParams.MATCH_PARENT,
                ),
            )
            windowHost = host
            // 收起态：窗口进入时若 pendingMode 已为 COLLAPSED，面板按收起态渲染 5-tab 条（activeTab = -1）。
            // ADR-266 D1：展开且无当前区（首开/上局收场）⇒ 恢复上次浏览的区（不回到「我方技能」）。
            activeTabHolder.value = when {
                pendingMode == OverlayWindowMode.COLLAPSED -> -1
                activeTabHolder.value < 0 -> loadSavedSection()
                else -> activeTabHolder.value.coerceAtLeast(0)
            }
            collapsedHolder.value = pendingMode == OverlayWindowMode.COLLAPSED
            windowManager.addView(host, params)
        } catch (e: Exception) {
            Log.e(TAG, "悬浮窗 addView 失败: ${e.message}")
            return
        }
        isShown = true
        registerConfigReceiver()
        compose.post { updateLayoutForCurrentOrientation() }
        compose.postDelayed({ updateLayoutForCurrentOrientation() }, 250)
        compose.postDelayed({ updateLayoutForCurrentOrientation() }, 700)
    }

    /** 创建 ComposeView 根视图（setContent + 拖拽触摸监听）。 */
    private fun createComposeView(): ComposeView = ComposeView(context).apply {
        // 同时挂 Lifecycle/SavedState 双 Owner：缺任一，ComposeView attach 到 Service overlay
        // 都会直接 FATAL（2026-08-27 崩溃修复，见 [OverlayHostOwners] 注释）。
        setViewTreeLifecycleOwner(overlayOwners)
        setViewTreeSavedStateRegistryOwner(overlayOwners)
        setContent {
            // 浮窗跟随「外观设置」覆写（2026-09-25）：AppThemeProvider 订阅同一 DataStore
            // 真相源（覆写优先，未设置回落系统深浅色）；mutableStateOf 可观察，
            // 主题切换即触发浮窗重组。不再恒按系统深浅色（与主 UI 分叉）。
            // ADR-274：浮窗跟随主题包（Q3 已拍板「跟随」），spec 由同一 Provider 解析
            LoyShowdownTheme(
                darkTheme = AppThemeProvider.resolveIsDark(context),
                spec = AppThemeProvider.currentSpec(context),
            ) {
                // 读取 stateHolder 订阅重组；render(state) 更新 value 即触发刷新。
                BattleOverlayPanel(
                    state = stateHolder.value,
                    aiRecommendation = aiRecommendationHolder.value,
                    aiAdvice = aiAdviceHolder.value,
                    isEngineActive = isEngineActiveHolder.value,
                    autoMode = autoModeHolder.value,
                    activeTab = activeTabHolder.value,
                    title = windowTitle,
                    onAction = onAction,
                    onTabSelected = { tab -> onTabSelected(tab) },
                    onEditFocusChanged = { active -> setEditFocus(active) },
                    inferenceModel = inferenceModelHolder.value,
                    inferenceUi = inferenceUiHolder.value,
                    onInferenceUi = { ui -> inferenceUiHolder.value = ui },
                    variants = variantsHolder.value,
                    onRequestVariants = { req ->
                        val merged = stateHolder.value
                        onRequestVariants?.invoke(req, merged)
                    },
                    speedModel = speedModelHolder.value,
                    speedUi = speedUiHolder.value,
                    onSpeedUi = { ui -> speedUiHolder.value = ui },
                    panelForm = panelFormHolder.value,
                    advisorModel = advisorModelHolder.value,
                    advisorMode = advisorModeHolder.value,
                    onAdvisorMode = { m -> advisorModeHolder.value = m },
                    // ADR-266 D3：钉选视图态（只影响「看哪只」，不改任何真值）
                    focusMySlot = focusMySlotHolder.value,
                    focusEnemySlot = focusEnemySlotHolder.value,
                    onFocusPet = { side, slot -> toggleFocus(side, slot) },
                    // ADR-266 D2：头动作（形态真相在 SettingsDataStore / 反馈在服务层）
                    onTogglePanelForm = { onTogglePanelForm?.invoke() },
                    onReportIssue = { onReportIssue?.invoke() },
                    // 2026-12-24 反馈引导批：首启引导条 + 局末补充卡片（内联，禁 Dialog）
                    showFeedbackHint = feedbackHintHolder.value,
                    onFeedbackHintDismiss = { dismissFeedbackHint() },
                    showFeedbackPrompt = feedbackPromptHolder.value,
                    onFeedbackNoteSubmit = { tags, note -> onFeedbackNoteSubmit?.invoke(tags, note) },
                )
            }
        }
        setOnTouchListener { _, event -> handleWindowTouch(event) }
    }

    /**
     * 行内编辑时临时让浮窗可聚焦（IME 需要），退出编辑立即恢复 `FLAG_NOT_FOCUSABLE`。
     *
     * 为什么必须切：面板宿主是 `TYPE_APPLICATION_OVERLAY + FLAG_NOT_FOCUSABLE`，
     * 不切则 IME 永远弹不出来；但长期可聚焦会抢游戏输入，所以只覆盖编辑窗口期。
     */
    fun setEditFocus(active: Boolean) {
        if (!isShown) return
        val root = windowHost ?: return
        val params = root.layoutParams as? WindowManager.LayoutParams ?: return
        if (active) {
            params.flags =
                params.flags and WindowManager.LayoutParams.FLAG_NOT_FOCUSABLE.inv()
            params.softInputMode =
                WindowManager.LayoutParams.SOFT_INPUT_ADJUST_RESIZE or
                WindowManager.LayoutParams.SOFT_INPUT_STATE_VISIBLE
        } else {
            params.flags = params.flags or WindowManager.LayoutParams.FLAG_NOT_FOCUSABLE
            params.softInputMode =
                WindowManager.LayoutParams.SOFT_INPUT_STATE_ALWAYS_HIDDEN or
                WindowManager.LayoutParams.SOFT_INPUT_ADJUST_NOTHING
        }
        runCatching {
            windowManager.updateViewLayout(root, params)
            if (active) {
                composeView?.requestFocus()
            } else {
                composeView?.clearFocus()
                val imm = context.getSystemService(Context.INPUT_METHOD_SERVICE)
                    as? InputMethodManager
                imm?.hideSoftInputFromWindow(composeView?.windowToken, 0)
            }
        }.onFailure { Log.w(TAG, "setEditFocus($active) 失败：${it.message}") }
    }

    /**
     * HUD 模式下的「幕布」：窗口保持 show（合并链依赖 `isShown`），但内容不可见且缩到 1×1。
     *
     * 为什么必须这样做（实机 2026-11-09）：`render(state)` 第一行是 `if (!isShown) return`，
     * 而协议真值合并（出战位/缺口/回合）就在 `render` 内部。HUD 模式若直接 `hide()` 面板，
     * 合并链整条不跑 ⇒ `onMergedState` 永不触发 ⇒ HUD 一块都建不出来（日志实证：
     * 只有 `HUD 预览 enabled=true` 与 `HUD ticker 启动`，零 render）。
     *
     * 副作用控制：`View.INVISIBLE` 仍参与布局与 Compose 重组（合并/状态照常推进），
     * 只是不绘制；窗口同时置 1×1 + `NOT_TOUCHABLE`，不吞游戏触摸。
     */
    fun setHudSuppressed(suppressed: Boolean) {
        val root = windowHost ?: return
        root.visibility = if (suppressed) View.INVISIBLE else View.VISIBLE
        val params = root.layoutParams as? WindowManager.LayoutParams ?: return
        if (suppressed) {
            params.width = 1
            params.height = 1
            params.x = 0
            params.y = 0
            params.flags = params.flags or
                WindowManager.LayoutParams.FLAG_NOT_TOUCHABLE or
                WindowManager.LayoutParams.FLAG_NOT_FOCUSABLE
        } else {
            applyModeToParams(params, pendingMode)
        }
        runCatching { windowManager.updateViewLayout(root, params) }
        Log.i(TAG, "[OVW#HUD] setHudSuppressed=$suppressed")
    }

    /** 隐藏窗口（释放资源）。 */
    fun hide() {
        if (!isShown) return
        runCatching { setEditFocus(false) }
        unregisterConfigReceiver()
        windowHost?.let { root ->
            try {
                windowManager.removeView(root)
            } catch (_: Exception) {
            }
        }
        windowHost = null
        composeView = null
        isShown = false
        dragging = false
        stateHolder.value = OverlayState.Empty
        // 关窗即清推断页缓存：下一局重新装配（签名置空 → 首帧即触发重建）。
        resetInference()
    }

    /**
     * 更新实时快照（由 [FloatingBallService.renderOverlayAfterShow] / render 透传）。
     *
     * 窗口未显示时忽略（下一次 show 会以最新快照渲染）。
     */
    fun render(state: OverlayState) {
        if (!isShown) return
        // ADR-181 P1：协议真值（0x1316 名单 / 0x131a 回合）由采集探针单点提供；
        // 窗口是所有生产者的唯一汇合点，在这里合并，避免 MainActivity/引擎各改一遍。
        val probe = ProtocolCaptureProbe.state.value
        // ADR-414 AD-3：**显示模式稳定化**（本局粘滞 + 单向升格）。
        // 必须在去重之前算——证据位（starterSeen/lockInSeen/roundNo/epoch）可能变化而
        // `state` 本身不变，漏算会让面板停在旧模式直到下一拍别的字段抖动。
        //
        // **只在协议采集运行时判定**（R-03 判据 4 防倒置）：`probe.running == false` = 视觉识别
        // 路径，探针 viewMode 恒空 ⇒ 若照常判定会恒 unknown、整局面板退化为仅回合动态（砍掉
        // 既有能力）。此时显式 `reset()`（不保留任何跨会话记忆）并透传原 viewMode 语义。
        val stabilizationActive = probe.running
        val stableViewMode = if (stabilizationActive) {
            battleViewMode.update(
                BattleViewModeMachine.Input(
                    // 采集会话标识：VpnService 重启后 epoch 从 1 重计，必须按会话复位（R-03 真 bug）。
                    session = probe.sessionStartMs,
                    epoch = probe.epoch,
                    starterSeen = probe.starterSeen,
                    lockInSeen = probe.lockInSeen,
                    roundNo = probe.roundNo,
                    judgeMode = probe.viewMode,
                ),
            )
        } else {
            battleViewMode.reset()
            lastLoggedViewMode = null
            VIEW_MODE_UNKNOWN
        }
        // ADR-414 AD-3 第 5 条（可复核）：模式落定/升格时留一条可 grep 的现场行
        // （证据位原样带出，供事后回归误判率；不写任何协议真值）。
        if (stabilizationActive && stableViewMode != lastLoggedViewMode) {
            lastLoggedViewMode = stableViewMode
            Log.i(
                TAG,
                "[OVW#MODE] 显示模式 → $stableViewMode session=${probe.sessionStartMs} " +
                    "epoch=${probe.epoch} starter=${probe.starterSeen} lockIn=${probe.lockInSeen} " +
                    "round=${probe.roundNo} judge=${probe.viewMode.ifBlank { "-" }}",
            )
        }
        // ADR-266 D5（去重）：协议探针每拍（1s）都会调用本方法，输入完全相同的拍
        // 直接返回——合并链每次要重建 12 只宠的身份/技能/效果表（数百次分配），
        // 空转没有任何收益。签名只收「本方法真正消费」的字段，新增消费点必须同步补签名。
        val probeSig = buildString {
            append(probe.epoch).append('|').append(probe.turn).append('|').append(probe.roundNo)
            append('|').append(probe.myLineup).append('|').append(probe.enemyLineup)
            append('|').append(probe.protocolActions.size).append('|').append(probe.protocolRounds.size)
            append('|').append(probe.liveHp.size).append('|').append(probe.effects.size)
            append('|').append(probe.skillPools.size)
            append('|').append(probe.myRoster.size).append('|').append(probe.enemyRoster.size)
            append('|').append(probe.captureStalled).append('|').append(probe.connectionsPredateProbe)
            append('|').append(probe.noTraffic).append('|').append(probe.protocolSilent)
            append('|').append(probe.protocolSilentSeconds).append('|').append(probe.error)
            append('|').append(probe.panelSnapshotJson.hashCode())
            // ADR-414 AD-3：模式判定的证据位也必须进签名（否则模式落定那一拍会被去重吃掉）。
            append('|').append(probe.starterSeen).append('|').append(probe.lockInSeen)
            append('|').append(probe.viewMode).append('|').append(probe.sessionStartMs)
            append('|').append(probe.running)
        }
        if (state == lastRenderedState && probeSig == lastRenderedProbeSig) return
        lastRenderedState = state
        lastRenderedProbeSig = probeSig
        val mergedRaw = if (probe.turn > 0 || probe.myLineup.isNotBlank() ||
            probe.enemyLineup.isNotBlank() || probe.protocolActions.isNotEmpty() ||
            probe.protocolRounds.isNotEmpty()
        ) {
            // 协议名单按槽序覆盖显示名（displayName 优先于图鉴名）：视觉识别的物种名
            // 只能作为后备，不得压过协议真值（CORR-UI-009 · 2026-10-22）。
            // 2026-10-22 追加：物种本身也取 0x132c 身份层（confId→图鉴），昵称取 0x1316；
            // 视觉仅在协议该槽缺失时补。
            val myNames = probe.myLineup.split(' ').filter { it.isNotBlank() }
            val enemyNames = probe.enemyLineup.split(' ').filter { it.isNotBlank() }
            // **必须按 (side, slot) 建索引**（2026-10-23 修）：两侧槽号都是 1..6，
            // 旧实现只按 slot 建表 ⇒ 敌方条目按到达顺序覆盖我方同槽 ⇒ 我方血条/技能显示成
            // 敌方的（「敌我错位」的显示层根因之一）。协议 JSON 每条都带 `side`，按侧分组。
            fun poolBySlot(side: String) = probe.skillPools
                .filter { it.side == side }
                .associateBy { it.slot }
            fun hpBySlot(side: String) = probe.liveHp
                .filter { it.side == side }
                .associateBy { it.slot }
            val myPoolBySlot = poolBySlot("my")
            val enemyPoolBySlot = poolBySlot("enemy")
            val myHpBySlot = hpBySlot("my")
            val enemyHpBySlot = hpBySlot("enemy")
            fun withProtocolIdentity(
                side: String,
                pets: List<OverlayPet>,
                names: List<String>,
                roster: List<ProtocolCaptureProbe.RosterRow>,
                creatures: List<String>,
                pool: Map<Int, ProtocolCaptureProbe.SkillPoolRow>,
                hp: Map<Int, ProtocolCaptureProbe.LiveHpRow>,
            ): List<OverlayPet> {
                // **协议专用卡**（对齐 Windows mirror:2527-2641）：引擎镜像未就绪（无宠/不足 6）时，
                // 用协议真值把 6 槽补满——回合 0 就呈现双方精灵，不让「引擎未就绪」空窗。
                // 占位标记只用于槽序对齐（不参战）：有协议名字的槽由下方 nickname 覆盖显示。
                val padded = (0 until 6).map { i ->
                    pets.getOrNull(i) ?: OverlayPet(
                        name = names.getOrNull(i).orEmpty(),
                        isPlaceholder = true,
                    )
                }
                // 效果账（et=2）：**优先 Rust 侧别阶梯给出的 (side, slot)**（2026-10-24：
                // roster 缺席时旧实现整表为空 ⇒ 状态栏空）；旧数据无 side/slot 才回落
                // roster 的 cluster 映射。
                val directEffects: Map<Int, List<OverlayStatusEffect>> = probe.effects
                    .filter { it.side == side && it.slot in 1..6 }
                    .groupBy { it.slot }
                    .mapValues { (_, rows) ->
                        rows.map { row ->
                            OverlayStatusEffect(
                                type = row.name.ifBlank { context.getString(R.string.overlay_effect_placeholder, row.effectId) },
                                stacks = row.stacks,
                            )
                        }
                    }
                val clusterBySlot: Map<Int, Long> = roster
                    .filter { it.clusterId > 0 }
                    .associate { it.slot to it.clusterId }
                // ADR-198：协议 buff 账（簇 id 为键；快照 + 增量 + 特性 = 真值）。
                val buffPetByCluster = probe.buffPets.associateBy { it.clusterId }
                fun mergeEffects(
                    protocolRows: List<OverlayStatusEffect>,
                    engineRows: List<OverlayStatusEffect>,
                ): List<OverlayStatusEffect> {
                    // 协议在前（同名先入即胜）；引擎兜底补齐协议未覆盖的状态。
                    val seen = HashSet<String>()
                    return (protocolRows + engineRows).filter { seen.add(it.type) }
                }
                fun mergeStatBuffs(
                    protocolRows: List<OverlayStatBuff>,
                    engineRows: List<OverlayStatBuff>,
                ): List<OverlayStatBuff> {
                    val seen = HashSet<String>()
                    return (protocolRows + engineRows).filter { seen.add(it.label) }
                }
                val effectBySlot: Map<Int, List<OverlayStatusEffect>> =
                    if (directEffects.isNotEmpty()) {
                        directEffects
                    } else {
                        clusterBySlot.entries.mapNotNull { (slot, cluster) ->
                            val rows = probe.effects.filter { it.clusterId == cluster }
                            if (rows.isEmpty()) {
                                null
                            } else {
                                slot to rows.map { row ->
                                    OverlayStatusEffect(
                                        type = row.name.ifBlank { context.getString(R.string.overlay_effect_placeholder, row.effectId) },
                                        stacks = row.stacks,
                                    )
                                }
                            }
                        }.toMap()
                    }
                return padded.mapIndexed { index, pet ->
                    val nickname = names.getOrNull(index)?.takeIf { it.isNotBlank() }
                    val entry = roster.firstOrNull { it.slot == index + 1 }
                    // ADR-198：该槽的协议 buff 账（簇 id 由 roster 槽位映射；roster 缺席 = 无）。
                    val protoBuffPet = clusterBySlot[index + 1]?.let { buffPetByCluster[it] }
                    val protoRows = protoBuffPet?.buffs.orEmpty().filter {
                        // ADR-255 D3：显示策略下沉 Rust（`displayable`）——元素印记 / 免疫 /
                        // 内部跟踪器整条丢弃；`hidden` 位仍保留（旧服务端无 displayable 时的兜底）。
                        !it.hidden && it.name.isNotBlank() && it.displayable
                    }
                    // 分桶改按 **displayStyle**（层数语义），不按 category：属性下降是 debuff，
                    // 只看类别会把「物攻等级降低」丢进 `×N` 桶（2026-11-01 实机「萌化-2」根因）。
                    val protoStatusRows = protoRows
                        .filter { it.displayStyle != "stat_level" }
                        .map {
                            OverlayStatusEffect(
                                type = it.name,
                                stacks = it.stacks,
                                kind = it.category,
                                buffId = it.buffId,
                            )
                        }
                    val protoStatRows = protoRows
                        .filter { it.displayStyle == "stat_level" }
                        .map {
                            OverlayStatBuff(
                                label = it.name,
                                stacks = it.stacks,
                                kind = it.category,
                                buffId = it.buffId,
                            )
                        }
                    // 名单链（Windows 同口径）：roster 物种名 > creature 形态级名
                    val species = entry?.name?.takeIf { it.isNotBlank() }
                        ?: creatures.getOrNull(index)?.takeIf { it.isNotBlank() }
                    val liveHp = hp[index + 1]
                    val liveHpValue = liveHp?.hp
                    val maxHp = liveHp?.hpMax?.takeIf { it > 0 } ?: pet.maxHp
                    pet.copy(
                        displayName = nickname ?: pet.displayName,
                        name = species ?: pet.name.ifBlank { nickname.orEmpty() },
                        // 协议属性（0x132c → 图鉴）；未到则保留原值。
                        types = if (entry != null && entry.types.isNotEmpty()) {
                            entry.types
                        } else {
                            pet.types
                        },
                        // 协议真实携带技能（0x131a 技能池）；未到则保留原值（空）。
                        protocolSkills = pool[index + 1]?.equippedNames ?: pet.protocolSkills,
                        // 实时血能真值（0x1324 同步块）；只覆盖已有观测的槽。
                        energy = liveHp?.energy ?: pet.energy,
                        hp = liveHpValue ?: pet.hp,
                        maxHp = maxHp,
                        hpPercent = if (liveHpValue != null && maxHp > 0) {
                            liveHpValue * 100.0 / maxHp
                        } else {
                            pet.hpPercent
                        },
                        fainted = if (liveHpValue != null) liveHpValue <= 0 else pet.fainted,
                        // 协议效果真值优先；引擎/视觉推算的状态在协议有账时被覆盖（ADR-198：
                        // 协议 buff 账带层数/分类/隐藏，优先于 et=2 精简账与引擎 fieldState）。
                        statusEffects = mergeEffects(
                            protoStatusRows,
                            effectBySlot[index + 1] ?: pet.statusEffects,
                        ),
                        statBuffs = mergeStatBuffs(protoStatRows, pet.statBuffs),
                        traitName = protoBuffPet?.traitName?.takeIf { it.isNotBlank() }
                            ?: pet.traitName,
                    )
                }
            }
            val mergedMy = withProtocolIdentity(
                "my", state.my, myNames, probe.myRoster, probe.creatureMy, myPoolBySlot, myHpBySlot,
            )
            val mergedEnemy = withProtocolIdentity(
                "enemy", state.enemy, enemyNames, probe.enemyRoster, probe.creatureEnemy,
                enemyPoolBySlot, enemyHpBySlot,
            )
            val activeMy = PanelSnapshotCodes.activeSlot(probe.panelSnapshotJson, "my")
            val activeEnemy = PanelSnapshotCodes.activeSlot(probe.panelSnapshotJson, "enemy")
            // 诊断（每回合一条）：出战位为 null 时，是"快照里没这个字段"还是"值为 null"？
            // 只有原文能判定，禁止在 UI 层猜（2026-11-09 HUD 侧整局 actMy/actEn 恒 null）。
            if (probe.roundNo != diagActiveTurn) {
                diagActiveTurn = probe.roundNo
                Log.i(
                    TAG,
                    "[OVW#ACTIVE] round=${probe.roundNo} actMy=$activeMy actEn=$activeEnemy " +
                        "snap.len=${probe.panelSnapshotJson.length} " +
                        "snap.head=${probe.panelSnapshotJson.take(360)}",
                )
            }
            state.copy(
                my = mergedMy,
                enemy = mergedEnemy,
                // 出战下标（B1 · ADR-351 P3）：改读快照 `displayCurrent`（Rust 单点：
                // 协议确证优先 / 引擎下标指向死者 ⇒ -1，CORR-BATTLE-052 同口径；分歧表 B1——
                // 协议槽夹取按**固定 6 槽显示域**，不按实到名单收紧）。快照缺席（旧 .so/
                // 装配未接）⇒ 原引擎下标透传（D5-③ 缺证不猜，本地推导副本已删）。
                myCurrentIdx = PanelSnapshotCodes.displayCurrent(probe.panelSnapshotJson, "my")
                    ?: state.myCurrentIdx,
                enemyCurrentIdx = PanelSnapshotCodes.displayCurrent(probe.panelSnapshotJson, "enemy")
                    ?: state.enemyCurrentIdx,
                // 记录状态徽标（标题条）在协议模式下**由阶段机决定**：旧实现取视觉会话相位，
                // 协议模式视觉可能一直不判对战 ⇒ 徽标恒「识别中」（实机 2026-10-23）。
                // 映射：BATTLE→「记录中」、SETTLE→「已结束」、其余保持视觉相位。
                phase = when (ProtocolSessionPhase.state.value.phase) {
                    ProtocolSessionState.BATTLE -> "BATTLE"
                    ProtocolSessionState.SETTLE -> "ENDED"
                    else -> state.phase
                },
                // **回合号 = 收束计数**（ADR-094）：probe.roundNo 是 FFI round_assembly 的
                // round_no；probe.turn 是 0x131a 的动作序号（hint），**只作诊断不显示**。
                protocolTurn = if (probe.roundNo >= 0) probe.roundNo else 0,
                protocolRoundKnown = probe.roundNo >= 0,
                protocolMyLineup = probe.myLineup,
                protocolEnemyLineup = probe.enemyLineup,
                panelGaps = PanelSnapshotCodes.gaps(probe.panelSnapshotJson),
                mySkillsKind = PanelSnapshotCodes.skillsKindBySlot(probe.panelSnapshotJson, "my"),
                enemySkillsKind = PanelSnapshotCodes.skillsKindBySlot(probe.panelSnapshotJson, "enemy"),
                protocolActiveMy = activeMy,
                protocolActiveEnemy = activeEnemy,
                protocolMyTeamName = com.loyshowdown.app.capture.ProtocolTeamImport.label.value,
                protocolActions = probe.protocolActions,
                protocolRounds = probe.protocolRounds,
                // 面板真值快照透传（ADR-351 P3：HUD/面板统一消费 v2 字段的唯一载体）。
                panelSnapshotJson = probe.panelSnapshotJson,
            )
        } else {
            state
        }
        // ADR-414 AD-3：面板/侧别措辞/HUD 一律消费**稳定化后**的模式（unknown 期不声明）。
        // `viewModeStabilized` 决定收口是否生效：视觉模式（采集未运行）传 false ⇒ 面板/HUD 全量。
        val merged = mergedRaw.copy(
            viewMode = if (stabilizationActive) stableViewMode else mergedRaw.viewMode,
            viewModeStabilized = stabilizationActive,
        )
        if (merged != lastEmittedMerged) {
            lastEmittedMerged = merged
            onMergedState?.invoke(merged)
        }
        // 采集健康无论走不走协议合并都必须透传：否则浮窗/面板看不到「为什么没数据」
        // （旧实现只在设置页拼 lines，captureStalled 正常 tick 也不 publish）。
        // 推断页模型入参变化（回合/出战位/技能面/观测面）→ 通知服务异步重建。
        // 只在签名变化时回调，避免每帧快照都触发一次仓库装配（L1-009）。
        val sig = inferenceSignature(merged)
        if (sig != lastInferenceSig) {
            lastInferenceSig = sig
            onInferenceDirty?.invoke(merged)
        }
        // ADR-266 D3 + ADR-351 P3 B10：钉选回落裁决已下沉 Rust（`panel_truth::resolve_focus`
        // 单点：槽阵亡/不存在 ⇒ 回落跟随场上）。本地职责只剩两件事：
        // ① 把当前钉选写进装配上下文（下一拍 `PanelInput.focus` 携带）；
        // ② 快照与「本拍所发钉选」一致时，用其裁决结果同步 holder（防上一拍快照
        //    回滚刚点击的新钉选；新点击最多滞后 1 拍生效，与整条链路节拍一致）。
        applySnapshotFocus(probe.panelSnapshotJson)
        // ADR-306 W1：解析一次（纯 JSON 读取；旧壳空串 ⇒ null，不作为任何判据）。
        val health = com.loyshowdown.app.capture.ProtocolCaptureHints.parseChannelHealth(
            probe.channelHealthJson,
        )
        stateHolder.value = merged.copy(
            captureStalled = probe.captureStalled,
            wildJson = probe.wildJson,
            networkChanged = probe.networkChanged,
            connectionsPredateProbe = probe.connectionsPredateProbe,
            noTraffic = probe.noTraffic,
            protocolSilent = probe.protocolSilent,
            protocolSilentSeconds = probe.protocolSilentSeconds,
            // ADR-306 W1：通道健康（Rust 单点判定 → 面板按 state/reason 呈现）。
            channelHealthState = health?.state ?: "",
            channelHealthReason = health?.reason ?: "",
            channelHealthLagSeconds = health?.lagSeconds ?: 0L,
            captureError = probe.error,
            protocolEpoch = probe.epoch,
        )
        // L1.7：记录本拍面板证据（内部按回合去重，开销 O(1)）。
        evidenceRecorder.observe(stateHolder.value, probe.epoch, probe.skillPools)
        maybeFlushEvidence(merged.finished, probe.epoch, merged.turn)
    }

    /**
     * 证据落盘（`filesDir/acceptance/epoch-<N>.json`），供离线跑 `acceptance_score`。
     *
     * 2026-11-08 修正：原来**只在 `finished=true` 时写**；实机那局 `epoch=1 turn=29`
     * 之后直接 stalled（对局结束但没走到 finished）⇒ 文件从未生成，打完一局零证据。
     * 现改为「每 +5 回合 或 终局」都覆盖刷新一次（文件很小）。写盘在守护线程（L1-015）。
     */
    private fun maybeFlushEvidence(finished: Boolean, epoch: Long, turn: Int) {
        if (epoch <= 0L) return
        // 换局：回合号从 1 重新开始，写盘节拍基线也要归零。
        if (epoch != evidenceFlushedEpoch) {
            evidenceFlushedEpoch = -1L
            evidenceFlushedTurn = 0
        }
        if (!finished && (turn - evidenceFlushedTurn) < 5) return
        val json = evidenceRecorder.inputJson("epoch-$epoch")
        if (json.isBlank()) return
        evidenceFlushedTurn = turn
        evidenceFlushedEpoch = epoch
        val dir = java.io.File(context.filesDir, "acceptance")
        Thread {
            runCatching {
                dir.mkdirs()
                java.io.File(dir, "epoch-$epoch.json").writeText(json)
            }.onFailure {
                android.util.Log.w("LoyFloating", "面板证据落盘失败：${it.message}")
            }
        }.apply { isDaemon = true }.start()
    }

    // ── ADR-266 D3：宠位聚焦（回落裁决已下沉 Rust，见 render 内 applySnapshotFocus）──

    /** 最近一次写进装配上下文的钉选（0 基；与 holder 比对判定「快照是否本拍所发」）。 */
    private var focusSentMy: Int? = null
    private var focusSentEnemy: Int? = null

    /** 把当前钉选写进装配上下文（toggle/回落同步/关局清场后调用）。 */
    private fun publishFocusToExtras() {
        focusSentMy = focusMySlotHolder.value?.takeIf { it in 0..5 }
        focusSentEnemy = focusEnemySlotHolder.value?.takeIf { it in 0..5 }
        com.loyshowdown.app.capture.PanelTruthExtras.setFocus(focusSentMy, focusSentEnemy)
    }

    /**
     * 快照焦点同步（B10）：holder 与 `focusSent*` 一致 = 快照确实以当前钉选为输入 ⇒
     * 采纳其裁决（钉住保留 / 回落清空）；不一致 = 新点击还没进快照 ⇒ 跳过本拍。
     */
    private fun applySnapshotFocus(snapshotJson: String) {
        val view = PanelSnapshotCodes.focus(snapshotJson) ?: return
        if (focusMySlotHolder.value != focusSentMy || focusEnemySlotHolder.value != focusSentEnemy) {
            return
        }
        when {
            view.pinned && view.side == "my" -> focusMySlotHolder.value = view.slot - 1
            view.pinned && view.side == "enemy" -> focusEnemySlotHolder.value = view.slot - 1
            else -> {
                // followActive：装配拍携带过钉选 ⇒ 该钉选被判回落（阵亡/槽缺席）。
                // 契约单焦点 ⇒ 任一拍至多携带一侧（敌方优先/双钉轮换，见 carryFocus）。
                if (focusSentEnemy != null) {
                    focusEnemySlotHolder.value = null
                    Log.i(TAG, "[OVW#FOCUS] 敌方钉选已被快照裁决回落（阵亡/槽缺席）→ 跟随场上")
                } else if (focusSentMy != null) {
                    focusMySlotHolder.value = null
                    Log.i(TAG, "[OVW#FOCUS] 我方钉选已被快照裁决回落（阵亡/槽缺席）→ 跟随场上")
                }
            }
        }
        publishFocusToExtras()
    }

    /**
     * 切换钉选：同槽重复点击 = 取消（回到跟随场上）；不同槽 = 改钉。
     *
     * 拒绝钉选已阵亡/越界槽——**交互即时判断保留**（点击时刻的体验闸，ADR-132 L5 同义）；
     * 钉住之后的「阵亡自动回落」不在此处（已下沉 Rust `resolve_focus`，见 [applySnapshotFocus]）。
     * 纯视图态，不触碰引擎与协议真值。
     */
    private fun toggleFocus(side: String, slot: Int) {
        val isMy = side == "my"
        val holder = if (isMy) focusMySlotHolder else focusEnemySlotHolder
        val pets = stateHolder.value.let { if (isMy) it.my else it.enemy }
        if (holder.value == slot) {
            holder.value = null
            Log.i(TAG, "[OVW#FOCUS] ${if (isMy) "我方" else "敌方"} 取消钉选 → 跟随场上")
            publishFocusToExtras()
            return
        }
        val pet = pets.getOrNull(slot)
        if (pet == null || pet.fainted) {
            Log.i(TAG, "[OVW#FOCUS] 拒绝钉选 ${if (isMy) "我方" else "敌方"}槽$slot（越界或已阵亡）")
            return
        }
        holder.value = slot
        Log.i(TAG, "[OVW#FOCUS] 钉选 ${if (isMy) "我方" else "敌方"}槽$slot「${pet.displayLabel}」")
        publishFocusToExtras()
    }

    /** 更新 AI 推荐动作（由 FloatingBallService 从引擎管理器透传）。 */
    fun renderAiRecommendation(recommendation: FloatingBattleEngineManager.AiRecommendation?) {
        aiRecommendationHolder.value = recommendation
    }

    /** 更新军师五区块建议（M2 2-1，由 FloatingBallService 从引擎管理器透传）。 */
    fun renderAiAdvice(advice: com.loyshowdown.feature.battleui.AdviceUi?) {
        aiAdviceHolder.value = advice
    }

    /** 设置引擎活跃状态（true = 交互模式；false = 只读模式）。 */
    fun setEngineActive(active: Boolean) {
        isEngineActiveHolder.value = active
    }

    /** 设置自动记录模式（由 FloatingBallService 按 record_mode 透传，实施规范 v1 §5.4）。 */
    fun setAutoMode(enabled: Boolean) {
        autoModeHolder.value = enabled
    }

    /** 应用窗口显示模式。 */
    fun applyMode(mode: OverlayWindowMode) {
        pendingMode = mode
        // 5-tab（2026-08-28）：同步面板 activeTab——收起态置 -1，展开态恢复至首个 tab。
        // ADR-266 D1：展开时若无当前区（首开/收场后）⇒ 回到上次浏览的区，而不是恒第 0 区。
        activeTabHolder.value = when (mode) {
            OverlayWindowMode.EXPANDED ->
                if (activeTabHolder.value < 0) loadSavedSection() else activeTabHolder.value.coerceAtLeast(0)
            else -> -1
        }
        // 通知面板按收起/展开态渲染（触发 Compose 重组）。
        collapsedHolder.value = mode == OverlayWindowMode.COLLAPSED
        val root = windowHost ?: composeView ?: return  // host 包装后 WLP 只在根视图上
        if (!isShown) return
        try {
            val params = root.layoutParams as WindowManager.LayoutParams
            applyModeToParams(params, mode)
            windowManager.updateViewLayout(root, params)
        } catch (_: Exception) {
        }
    }

    /**
     * 复位展开态（对局收尾专用，2026-09-17 用户拍板 · 对齐 Windows OverlayRoot 的关局收起）。
     *
     * 关局后上一回合展开的 tab 不应残留到下一局：[show] 只做 `coerceAtLeast(0)`，
     * 会把上一局的 tab 索引原样带过去（这正是「关闭对局后上一回合展开的窗口仍默认展开」的成因）。
     *
     * **只能在对局收尾出口调用**：[hide] 是逐帧高频调用（MainActivity 浮窗门控 / 切出前台 /
     * onDestroy 都会调），放进 [hide] 会打断对局中用户手动展开的 tab。
     */
    fun resetExpandedTabs() {
        activeTabHolder.value = -1
        collapsedHolder.value = false
        // ADR-266 D3：钉选是「本局视图态」，收场必须清——跨局钉着一只不存在的槽会显示空卡。
        // ADR-266 D1：**不清**分区记忆（下次展开回到用户上次看的区；对齐 Windows P1-8）。
        focusMySlotHolder.value = null
        focusEnemySlotHolder.value = null
        publishFocusToExtras()
    }

    private fun applyModeToParams(
        params: WindowManager.LayoutParams,
        mode: OverlayWindowMode,
    ) {
        when (mode) {
            OverlayWindowMode.EXPANDED -> {
                val (sw, sh) = realScreenSize()
                val density = context.resources.displayMetrics.density
                // 居中浮层（2026-11-02 实机用户圈定红/蓝框，ADR-259）：
                // 全宽底部 sheet 在横屏游戏里吃掉下半屏（战场/技能区被遮）；
                // 改为屏幕中部居中卡片：宽 ≈ 78% 屏宽、高 ≤ 52% 屏高（横屏短边），
                // 顶部留出双方血条区、底部留出游戏技能按钮区。
                val screenW = maxOf(sw, sh)
                val screenH = minOf(sw, sh)
                params.width = ((screenW - 2 * SHEET_MARGIN_DP * density) * FLOATING_WIDTH_RATIO).toInt()
                params.height = if (expandedHeightPx > 0) {
                    minOf(expandedHeightPx, (screenH * SHEET_HEIGHT_RATIO).toInt())
                } else {
                    (screenH * SHEET_HEIGHT_RATIO).toInt()
                }
                // FLAG_NOT_TOUCH_MODAL：窗口边界外的触摸放行给底层游戏。缺这个 flag 时
                // overlay 会吞掉全屏触摸（真机反馈「除浮窗外全屏不可点」，2026-08-27 修复）；
                // 窗口自身保持可交互（清掉 NOT_TOUCHABLE）。
                params.flags =
                    (params.flags or WindowManager.LayoutParams.FLAG_NOT_TOUCH_MODAL) and
                        WindowManager.LayoutParams.FLAG_NOT_TOUCHABLE.inv()
                // gravity 固定 BOTTOM|CENTER_HORIZONTAL（拖拽坐标系基准，禁改 CENTER——
                // 2026-11-02 实机：CENTER 下拖拽 x/y 语义全变且负值被钳成「拖不动」）。
                // 居中浮层的位置用**底边间距**表达：y = 24% 屏高 ⇒ 面板体落在
                // y 24%~76%（顶部血条 ≤12%、底部按钮 ≥78% 均不遮，ADR-259）。
                params.gravity = android.view.Gravity.BOTTOM or android.view.Gravity.CENTER_HORIZONTAL
                windowX = 0
                windowY = (screenH * FLOATING_BOTTOM_GAP_RATIO).toInt()
            }
            OverlayWindowMode.COLLAPSED -> {
                val (cw, ch) = collapsedBarSizePx()
                val oldH = params.height
                val oldY = params.y
                val oldX = params.x
                params.width = cw
                params.height = ch
                params.flags =
                    (params.flags or WindowManager.LayoutParams.FLAG_NOT_TOUCH_MODAL) and
                        WindowManager.LayoutParams.FLAG_NOT_TOUCHABLE.inv()
                params.gravity = android.view.Gravity.BOTTOM or android.view.Gravity.CENTER_HORIZONTAL
                if (userMovedWindow) {
                    // 实机 2026-11-02 用户口径：收起后**留在拖到的位置**，不许甩回底部。
                    // 保持窗口顶边不变：y_new = y_old + (oldH − ch)，再钳进屏幕。
                    val (_, shC) = realScreenSize()
                    windowX = oldX
                    windowY = (oldY + (oldH - ch)).coerceIn(0, (shC - ch).coerceAtLeast(0))
                } else {
                    // 未拖过（默认流）：贴底。
                    windowX = 0
                    windowY = 0
                }
            }
            OverlayWindowMode.INACTIVE -> {
                val (sw, sh) = realScreenSize()
                // 只读穿透态：全屏不可触摸（等价于「浮窗消失但状态仍在」）。
                params.width = sw
                params.height = sh
                params.flags =
                    (params.flags and WindowManager.LayoutParams.FLAG_NOT_TOUCH_MODAL.inv()) or
                        WindowManager.LayoutParams.FLAG_NOT_TOUCHABLE
            }
        }
        // 统一回写坐标：使收起/展开切换后窗口立即吸附到目标边（贴边）。
        params.x = windowX
        params.y = windowY
    }

    /**
     * 收起态尺寸（5-tab 重构 2026-08-28）：宽度 = 40% 屏宽（容纳 5 个 tab），
     * 高度 = 顶部标题条 + 5-tab 条（与 [BattleOverlayPanel] 收起态内容高度一致，
     * 避免「灰色空矩形框」——WLP 高度与内容高度对齐）。
     */
    private fun collapsedBarSizePx(): Pair<Int, Int> {
        val (sw, sh) = realScreenSize()
        val density = context.resources.displayMetrics.density
        // 收起态 = 与收窄后的主窗**同宽**（2026-11-02 实机用户口径「收起要和主窗一致」；
        // 旧全宽 sheet 时代的「与展开态同宽=屏宽−留白」已废）。同一公式禁止两处口径。
        val screenW = maxOf(sw, sh)
        val width = ((screenW - 2 * SHEET_MARGIN_DP * density) * FLOATING_WIDTH_RATIO).toInt()
            .coerceAtLeast((COLLAPSED_MIN_WIDTH_DP * density).toInt())
        val height = ((HEADER_HEIGHT_DP + TAB_BAR_HEIGHT_DP) * density).toInt()
        return width to height
    }

    /**
     * tab 条点击回调（5-tab 折叠/展开交互）：点一个 tab 展开、点同名 tab 收起。
     *
     * 展开（tab >= 0）时窗口转 EXPANDED，收起（-1）时窗口转 COLLAPSED，并同步
     * 面板 [activeTabHolder] 与 [collapsedHolder] 触发重组、更新窗口尺寸。
     */
    private fun onTabSelected(tab: Int) {
        // ADR-206 §7 埋点（`overlay-page` / action=view / layout=tab）：
        // Android 侧此通道只有 logcat（服务端事件目录未登记该事件，接入属后续批）；
        // Windows 侧同事件落 `overlay-section` diag，口径一致便于对比。
        // ADR-414 AD-3：观战态 / 判定未落定只有「回合动态」一格（区号恒 0）。
        val spectate = battleViewMode.mode != VIEW_MODE_PARTICIPATE
        val names = when {
            spectate -> listOf("turnlog")
            panelFormHolder.value == "b" -> PAGE_NAMES_B
            else -> PAGE_NAMES_A
        }
        val pageName = names.getOrElse(tab) { "collapsed" }
        Log.i(TAG, "[OVW#PAGE] page=$pageName action=view layout=tab")
        if (tab >= 0) onPageView?.invoke(pageName, "tab", "3page")
        activeTabHolder.value = tab
        // ADR-266 D1：只在「点开某区」时写记忆；收起（-1）不覆盖用户上次选择。
        saveSection(tab)
        val mode = if (tab >= 0) OverlayWindowMode.EXPANDED else OverlayWindowMode.COLLAPSED
        pendingMode = mode
        collapsedHolder.value = mode == OverlayWindowMode.COLLAPSED
        val root = windowHost ?: composeView ?: return
        if (!isShown) return
        try {
            val params = root.layoutParams as WindowManager.LayoutParams
            applyModeToParams(params, mode)
            windowManager.updateViewLayout(root, params)
            Log.i(TAG, "[OVW#TAB] tab=$tab → mode=$mode ${params.width}x${params.height}")
        } catch (_: Exception) {
        }
    }

    /**
     * 推断页模型输入签名：任一维度变化即需重建（同值时复用上一份模型）。
     *
     * 覆盖：回合 / 天气 / 双方出战位 / 双方存活与技能面 / 协议名单与技能池 /
     * 敌方已观测技能。故意不含 HP（模型不挂血条，血量进验证面）。
     */
    private fun inferenceSignature(state: OverlayState): String = buildString {
        append(state.protocolTurn).append('|').append(state.turn)
        append('|').append(state.weather)
        append('|').append(state.myCurrentIdx).append('|').append(state.enemyCurrentIdx)
        append('|').append(state.protocolMyLineup).append('|').append(state.protocolEnemyLineup)
        state.my.forEach { p ->
            append('|').append(p.displayLabel).append('/').append(p.fainted)
            append('/').append(p.skills.joinToString(",") { it.name })
            append('/').append(p.protocolSkills.joinToString(","))
        }
        state.enemy.forEach { p ->
            append('|').append(p.displayLabel).append('/').append(p.fainted)
            append('/').append(p.skills.joinToString(",") { it.name })
            append('/').append(p.protocolSkills.joinToString(","))
        }
        append('|').append(state.enemyObservedSkills.joinToString(","))
        // B4：速度区间随先手观测收窄 ⇒ 逐宠速度进入签名（否则速度线不刷新）。
        state.my.forEach { p -> append("|m").append(p.speed) }
        state.enemy.forEach { p -> append("|e").append(p.speed).append('/').append(p.natureName) }
    }

    // ── 拖拽（顶部条带触摸接管，其余透传 Compose）──────────────────

    /** 拖拽落点标记：用户拖过之后，收起/展开切换不再把窗口甩回默认锚点。 */
    private var userMovedWindow = false

    private fun handleWindowTouch(event: MotionEvent): Boolean {
        if (!isShown) return false
        val density = context.resources.displayMetrics.density
        val bandPx = (BAND_DP * density).toInt()
        val root = windowHost ?: composeView ?: return false
        val wlp = root.layoutParams as? WindowManager.LayoutParams ?: return false

        when (event.action) {
            MotionEvent.ACTION_DOWN -> {
                // 仅顶部拖拽带内接管；其余区域透传给 Compose。
                // ADR-266 D2：标题条右端是动作钮（形态/反馈），必须让 Compose 拿到点击——
                // 否则 OnTouchListener 在 dispatchTouchEvent 阶段就吞掉 DOWN，按钮永远点不到。
                if (event.y > bandPx) return false
                val reservedPx = (HEADER_ACTIONS_RESERVED_DP * density).toInt()
                if (wlp.width > 0 && event.x >= (wlp.width - reservedPx)) return false
                initialX = wlp.x
                initialY = wlp.y
                initialTouchX = event.rawX
                initialTouchY = event.rawY
                dragging = false
                return true
            }
            MotionEvent.ACTION_MOVE -> {
                if (event.y > bandPx && !dragging) return false
                if (!dragging) {
                    val dx = event.rawX - initialTouchX
                    val dy = event.rawY - initialTouchY
                    if (dx * dx + dy * dy > CLICK_THRESHOLD_PX * CLICK_THRESHOLD_PX) {
                        dragging = true
                    }
                }
                if (dragging) {
                    // 拖拽恢复（2026-11-02 实机用户要求：面板必须可拖动让位）。
                    // gravity = BOTTOM|CENTER_HORIZONTAL：x = 相对水平中心的偏移，
                    // y = 窗口底边到屏幕底边的间距（上拖 = 手指上移 = 间距增大）。
                    userMovedWindow = true
                    val (swD, shD) = realScreenSize()
                    val dxPx = (event.rawX - initialTouchX).toInt()
                    val dyPx = (event.rawY - initialTouchY).toInt()
                    val xMax = ((swD - wlp.width) / 2).coerceAtLeast(0)
                    wlp.x = (initialX + dxPx).coerceIn(-xMax, xMax)
                    wlp.y = (initialY - dyPx).coerceIn(0, (shD - wlp.height).coerceAtLeast(0))
                    runCatching { windowManager.updateViewLayout(root, wlp) }
                    return true
                }
                return false
            }
            MotionEvent.ACTION_UP, MotionEvent.ACTION_CANCEL -> {
                val wasDragging = dragging
                val isUp = event.actionMasked == MotionEvent.ACTION_UP
                dragging = false
                // sheet 锚定：不再记忆落点（旧侧栏的 window_x/y 记忆已停用）。
                // 顶部条带内未拖动的点击 → 折叠/展开切换（2026-08-27 用户反馈缺收起入口）
                if (!wasDragging && isUp) {
                    toggleExpandedCollapsed(root, wlp)
                    return true
                }
                return wasDragging
            }
            else -> return false
        }
    }

    /** 展开↔折叠切换：唯一用户入口是顶部条带的轻点（与拖拽用位移阈值区分）。 */
    private fun toggleExpandedCollapsed(view: View, wlp: WindowManager.LayoutParams) {
        val expanding = pendingMode != OverlayWindowMode.EXPANDED
        val next = if (expanding) OverlayWindowMode.EXPANDED else OverlayWindowMode.COLLAPSED
        pendingMode = next
        // 5-tab（2026-08-28）：展开默认打开第 0 个 tab（我方操作），收起置 -1（全部收起）。
        // ADR-266 D1：展开时恢复上次浏览的区（无记忆才回 0）。
        activeTabHolder.value = if (expanding) {
            if (activeTabHolder.value < 0) loadSavedSection() else activeTabHolder.value.coerceAtLeast(0)
        } else {
            -1
        }
        // 通知面板切换收起/展开渲染（触发重组）。
        collapsedHolder.value = !expanding
        applyModeToParams(wlp, next)
        try {
            windowManager.updateViewLayout(view, wlp)
            Log.i(TAG, "[OVW#TOGGLE] 条带点击切换 → $next ${wlp.width}x${wlp.height} activeTab=${activeTabHolder.value}")
        } catch (_: Exception) {
        }
    }

    // ── 方向变化 ──

    private fun registerConfigReceiver() {
        unregisterConfigReceiver()
        configReceiver = object : BroadcastReceiver() {
            override fun onReceive(context: Context, intent: Intent) {
                if (intent.action != Intent.ACTION_CONFIGURATION_CHANGED) return
                updateLayoutForCurrentOrientation()
            }
        }
        try {
            context.registerReceiver(configReceiver, IntentFilter(Intent.ACTION_CONFIGURATION_CHANGED))
        } catch (_: Exception) {
            configReceiver = null
        }
    }

    private fun unregisterConfigReceiver() {
        configReceiver?.let {
            try { context.unregisterReceiver(it) } catch (_: Exception) {}
        }
        configReceiver = null
    }

    private fun updateLayoutForCurrentOrientation() {
        if (!isShown) return
        val view = windowHost ?: composeView ?: return
        val params = view.layoutParams as? WindowManager.LayoutParams ?: return
        applyModeToParams(params, pendingMode)
        val (sw, sh) = realScreenSize()
        if (pendingMode != OverlayWindowMode.INACTIVE) {
            val density = context.resources.displayMetrics.density
            val minH = (60 * density).toInt()
            val maxH = ((sh - 8 * density)).toInt().coerceAtLeast(minH)
            params.height = params.height.coerceIn(minH, maxH)
        }
        // 2026-09-03 位置记忆（第二版）：展开/收起/只读一律不自动贴边，保留用户拖拽/记忆的
        // windowX/windowY，仅钳制到新视口内（收起态同口径，收起/展开切换不跳动）。
        windowX = windowX.coerceIn(0, (sw - params.width).coerceAtLeast(0))
        windowY = windowY.coerceIn(0, (sh - params.height).coerceAtLeast(0))
        params.x = windowX
        params.y = windowY
        try {
            windowManager.updateViewLayout(view, params)
            Log.i(TAG, "[OVW#ORIENT] 方向变化，更新窗口尺寸 ${params.width}x${params.height} x=$windowX mode=$pendingMode")
        } catch (_: Exception) {
            return
        }
    }

    private fun realScreenSize(): Pair<Int, Int> {
        return if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R) {
            val bounds = windowManager.currentWindowMetrics.bounds
            bounds.width() to bounds.height()
        } else {
            @Suppress("DEPRECATION")
            val m = android.util.DisplayMetrics()
            @Suppress("DEPRECATION")
            windowManager.defaultDisplay.getRealMetrics(m)
            m.widthPixels to m.heightPixels
        }
    }
}
