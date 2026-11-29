package com.loyshowdown.app.overlay

import android.content.Context
import android.graphics.Color
import android.graphics.PixelFormat
import android.graphics.Typeface
import android.graphics.drawable.GradientDrawable
import android.os.Build
import android.os.Handler
import android.os.Looper
import android.text.Editable
import android.text.SpannableStringBuilder
import android.text.Spanned
import android.text.TextUtils
import android.text.TextWatcher
import android.text.style.AbsoluteSizeSpan
import android.text.style.ForegroundColorSpan
import android.util.Log
import android.view.Gravity
import android.view.MotionEvent
import android.view.View
import android.view.WindowManager
import android.view.inputmethod.InputMethodManager
import android.widget.CheckBox
import android.widget.EditText
import android.widget.FrameLayout
import android.widget.LinearLayout
import android.widget.ScrollView
import android.widget.TextView
import com.loyshowdown.app.R
import com.loyshowdown.app.theme.AppThemeProvider
import com.loyshowdown.core.data.search.SearchCore
import com.loyshowdown.core.ui.theme.LoyPalette
import com.loyshowdown.core.ui.theme.loyPaletteFor
import org.json.JSONArray
import org.json.JSONObject
import androidx.compose.ui.graphics.toArgb
import com.loyshowdown.core.ui.theme.Tokens

/**
 * 首发选择悬浮面板 — 系统级 Overlay 窗口。
 *
 * 实际实现效果（v5，2026-08-30 ADR-032 两次确认改造）：
 * - TYPE_APPLICATION_OVERLAY 窗口，显示在游戏画面之上（无需切换应用）
 * - 三态 + 临时编辑子态：
 *   ① loading：点击悬浮球后立即显示「识别中…」（12 槽灰色占位）
 *   ② result：识别完成显示双方 6+6 精灵名，标题「识别阵容」；
 *     点击 chip 直接进入编辑（长按无功能）；底部「取消 / 确认」
 *   ③ lead（首发分析，纯参考呈现）：result 态点「确认」→ 回调
 *     [onAnalyzeLineup]（语义 = 用户已确认阵容修正完毕，自动触发首发分析）
 *     并切入本态；顶部建议区初始「正在分析…」，分析完成后经 `lead_analysis`
 *     载荷下发文案；**本态不含任何操作**（chip 点击无效、无首发标记交互），
 *     底部仅「好的」按钮 → 收起面板
 *   ④ editing：result 态点击槽位进入（搜索框 + 过滤列表，petList 由宿主传入）
 * - 「好的」→ 收起面板（双方实际首发以进入战斗后场上头像识别为准，
 *   ADR-032 S2b 首帧校准；本面板不再产出首发槽位）
 * - 「取消」/「✕」→ [onCancel]
 *
 * 生命周期：由 [FloatingBallService] 持有；服务 onDestroy 时必须调用 [hide]。
 */
class LineupSelectionPanel(private val context: Context) {

    companion object {
        private const val SIDE_MY = 0
        private const val SIDE_ENEMY = 1
        const val STAGE_LOADING = 0
        const val STAGE_RESULT = 1
        const val STAGE_LEAD = 2
        const val STAGE_ERROR = 3

        /**
         * 槽位低置信阈值（ADR-013 S1-2）：NCC 置信度低于此值且有确定精灵的槽，
         * chip 右上角亮「低置信」角标，引导用户点按确认（确认即产出纠正样本）。
         */
        private const val LOW_CONFIDENCE_THRESHOLD = 0.75

        // ── 窄条自适应（2026-08-30，避开标定识别区） ──────────────
        // 首发界面两侧为识别标定区：左名字区 0~22%、右名字区 80~100%，
        // 左右宠物头像区 ≈6% 与 ≈90%。面板收窄为屏宽 55% 并居中
        //（占 22.5%~77.5%），完全避开左右标定区，识别图不再被面板污染。
        // 2026-11-02 实机用户反馈「面板太宽遮游戏 UI」：0.55 → 0.45。
        // 标定约束不变：仍避开左右名字识别区（0~22% / 80~100%）——
        // 0.45 宽居中后占 27.5%~72.5%，两侧余量反而更大。
        private const val PANEL_WIDTH_RATIO = 0.45f
        // 原面板宽（72%）作为缩放基准：窄条后内部元素（6 列网格/标题/按钮）
        // 整体等比缩小，保证「内容大小一并调整」。
        private const val PANEL_SOURCE_WIDTH_RATIO = 0.72f
        // 高度按真机首发标定区域精确计算（2670x1200，居中 Gravity.CENTER），
        // 面板必须「上不盖双方分数区、下不盖确认首发按钮」：
        //   - 上界：分数区下沿 left_player_rank = 0.0883 + 0.03 = 0.1183
        //     → 面板顶部 (1-H)/2 ≥ 0.1183 → H ≤ 0.7634
        //   - 下界：确认首发按钮 start_lineup_confirme 上沿 = 0.8776
        //     → 面板底部 (1+H)/2 ≤ 0.8776 → H ≤ 0.7552（更严，为绑定约束）
        //   → 取 H=0.72（留 3.5% 余量，涵盖圆角与边缘留白）：面板顶部 14%、
        //     底部 86%，完全避开 8.83%~11.83% 分数区与 87.76%~93.91% 确认按钮。
        //     双方分数区（左 31.97%~38.2%、右 61.75%~67.98%）与确认按钮
        //     （45.43%~53.5%）都落在面板横向带 22.5%~77.5% 内，故必须靠高度避开。
        private const val PANEL_HEIGHT_RATIO = 0.72f

        /**
         * 首发面板自动进建议等待（ADR-253，2026-11-02）。
         *
         * result 态停留满 10s 后自动走与「确认」同一条通道（[onAnalyzeLineup] + lead 态）
         * ——用户 2026-11-01 口径「选择阵容时间可以给到 10 秒，然后自动跳到 AI 首发建议」。
         * 面板是**只读参考**（CORR-RECOG-054：确认 ≠ 人工修正，不改真值）；自动推进同样
         * 不改真值。用户编辑中 / 面板收起 / 阶段切换即取消，不抢操作。
         */
        private const val AUTO_ADVANCE_MS = 10_000L

        /**
         * 首发分析等待上限（ADR-255 D6）。
         *
         * ADR-255 起「自动推进 / 确认」只发载荷、**stage 留 result**，等 `lead_analysis`
         * 回推才切 lead（桌面 2026-11-02 实机：本地先切 ⇒ 整块只剩背景色）。
         * 宿主异常或推送丢失时用本超时兜底，避免用户永久停在 result 态。
         */
        private const val ANALYSIS_TIMEOUT_MS = 20_000L
    }

    /**
     * 主题感知调色板（跟随「外观设置」覆写，2026-09-25；覆写未设置时回落系统深浅色）。
     * 浮窗替代原硬编码 `0xE61F2933` 深色背景 / `Tokens.Colors.X`，
     * 使面板在深浅色间统一取色，消除「黑白两套 UI」割裂。
     */
    // ADR-274：跟随主题包（Q3「浮窗跟随」）。currentSpec 内已含深色判定，故不再单独传 isDark。
    private val palette: LoyPalette get() = loyPaletteFor(AppThemeProvider.currentSpec(context))

    /** Compose Color → Android ARGB Int（令牌消费辅助）。 */
    private fun androidx.compose.ui.graphics.Color.toArgb(): Int =
        android.graphics.Color.argb(
            (alpha * 255).toInt(),
            (red * 255).toInt(),
            (green * 255).toInt(),
            (blue * 255).toInt(),
        )

    private val windowManager =
        context.getSystemService(Context.WINDOW_SERVICE) as WindowManager

    private var rootView: LinearLayout? = null
    private var shown = false

    /** 当前面板阶段（loading / result / lead）。editing 是 result 的临时子态。 */
    private var stage = STAGE_LOADING

    // ── 视图容器 ──
    private var resultContainer: LinearLayout? = null
    private var editContainer: LinearLayout? = null
    private var editTitle: TextView? = null
    private var editInput: EditText? = null
    private var editList: LinearLayout? = null
    private var loadingHint: TextView? = null

    /** 面板主标题（随阶段切换「识别阵容」/「首发选择」） */
    private var headerTitle: TextView? = null

    /** lead 态顶部首发分析建议区（初始「正在分析…」，分析完成下发文案） */
    private var analysisHint: TextView? = null

    /** 分析中动态等待效果（「正在分析…」三点轮询） */
    private var analysisAnimHandler: Handler? = null
    private var analysisAnimRunning = false
    private var analysisDotCount = 0

    /** 自动进建议计时（result 态起算 10s；hide / 编辑 / 确认 / 切阶段即取消）。 */
    private val autoAdvanceHandler = Handler(Looper.getMainLooper())
    private var autoAdvancePending = false
    /** ADR-255 D6：已请求分析、等 `lead_analysis` 回推（true 期间 stage 仍留 result）。 */
    private var analysisPending = false
    private val analysisTimeoutHandler = Handler(Looper.getMainLooper())

    /** 底部按钮（左/右），随阶段切换文案与行为 */
    private var footerLeft: TextView? = null
    private var footerRight: TextView? = null

    /** 每方 6 个精灵 chip 容器（我方 0-5 / 对方 0-5），内嵌居中精灵名 + 左上角序号角标 */
    private val myChips = arrayOfNulls<FrameLayout>(6)
    private val enemyChips = arrayOfNulls<FrameLayout>(6)

    /** 双方精灵展示名（种族名·形态名） */
    private val myNames = Array(6) { "空" }
    private val enemyNames = Array(6) { "空" }

    /** 双方玩家自定义名（OCR display_name，第二行小字展示；null = 无昵称） */
    private val myNicknames = arrayOfNulls<String>(6)
    private val enemyNicknames = arrayOfNulls<String>(6)

    /** 双方精灵原始数据（name + form），供确认时序列化编辑后的完整数据 */
    private val myData = Array(6) { JSONObject().put("name", "").put("form", "") }
    private val enemyData = Array(6) { JSONObject().put("name", "").put("form", "") }

    /** 全部精灵名列表（MainActivity 注入 PetForm 最细粒度条目「名称（形态）」，供编辑搜索本地过滤） */
    private val petList = mutableListOf<String>()

    // ── 折叠 / 拖拽（2026-08-27 对齐白色战斗浮窗交互）──────────────
    /** 折叠态：窗口缩成标题条带小框；轻点条带在展开↔折叠间切换。 */
    private var isCollapsed = false

    /** 展开态尺寸快照（折叠→展开恢复）。 */
    private var restoreWidthPx = 0
    private var restoreHeightPx = 0

    /** 标题条带（root 首个子项）：展开=拖拽柄+折叠开关；折叠=小窗本体。 */
    private var titleBandView: LinearLayout? = null
    private var titleToggleArrow: TextView? = null

    /** 条带拖拽状态（与白色浮窗同一套位移阈值区分轻点/拖动）。 */
    private var bandDragging = false
    private var lastRawX = 0f
    private var lastRawY = 0f

    /** 轻点/拖动判定位移阈值（px，平方比较）。 */
    private val bandTapSlopPx = dp(10)

    /** 大师以下：敌方阵容不可见（阶段六 v1.3 段位判定手动标注，最高优先）。
     *  默认由载荷 tier 判定（§4.2：master_below→true / master_above→false，
     *  unknown 回退 enemyHidden 推断值），用户可勾选/取消覆盖。 */
    private var enemyHidden = false

    /** result 态「敌方阵容不可见（大师以下）」开关（阶段六 v1.3 §14.2）。 */
    private var enemyHiddenToggle: CheckBox? = null

    /** 队伍匹配结果容器（result 态显示在「我方」section 上方）。 */
    private var teamMatchContainer: LinearLayout? = null

    /** 已解析的队伍匹配结果（从载荷 teamMatches JSON 解析）。 */
    private val teamMatches = mutableListOf<TeamMatch>()

    /** 当前选中的队伍匹配索引（-1 = 未选中任何队伍，使用识别结果）。 */
    private var selectedTeamMatchIndex = -1

    // ── 我方/对方区块容器（2026-08-30 阵容卡片化改造）──────────────
    // 我方匹配命中后，主面板以「候选阵容卡片」为呈现，隐藏我方 6 槽网格
    //（myGridContainer）；无匹配时回退展示识别的 6 槽。
    // 敌方保持现状槽位；敌方不可见时以占位文案（enemyHiddenPlaceholder）显示。
    private var myAreaContainer: LinearLayout? = null
    private var enemyAreaContainer: LinearLayout? = null
    /** 我方 6 槽网格容器（匹配命中时隐藏，只读候选卡片；无匹配时展示识别结果）。 */
    private var myGridContainer: LinearLayout? = null
    /** 对方 6 槽网格容器（敌方不可见时隐藏，改显占位文案）。 */
    private var enemyGridContainer: LinearLayout? = null
    /** 敌方不可见占位文案（大师以下：敌方区域显示「敌方阵容不可见」）。 */
    private var enemyHiddenPlaceholder: TextView? = null

    /**
     * 段位徽章行（2026-11-03 用户需求）：双方徽章裁剪图 + 识别结论。
     *
     * 为什么放在首发面板：用户要求「最好能在首发的面板上呈现识别的结果，这样我可以肉眼验证」。
     * 数据由 `TierBadgeDetector` 从首发整屏截图产出；无截屏权限时整行显示「段位未识别」。
     */
    private var tierBadgeRow: LinearLayout? = null

    // ── 底部可折叠调试区（2026-08-30）────────────────────────────
    // 展示双方 12 只精灵的「小头像识别形态名 + 文字识别昵称」原始结果，
    // 供开发阶段评估识别效果；独立于我方 teamMatch 选中态。
    private var debugContainer: LinearLayout? = null
    private var debugBody: LinearLayout? = null
    private var debugToggleArrow: TextView? = null
    private var debugExpanded = false
    // 双方识别快照（primary = 形态名展示，secondary = 昵称），0-5。
    // 在 showResult 时从载荷 myLineup/enemyLineup 直接快照，此后不随选中态变化。
    private val debugMyPrimary = Array(6) { "空" }
    private val debugMySecondary = arrayOfNulls<String>(6)
    private val debugEnemyPrimary = Array(6) { "空" }
    private val debugEnemySecondary = arrayOfNulls<String>(6)

    // 槽位置信度快照（ADR-013 S1-2）：showResult 时从载荷读入，null = 载荷未带/空槽。
    private val myConfidences = arrayOfNulls<Double>(6)
    private val enemyConfidences = arrayOfNulls<Double>(6)

    /**
     * 队伍槽位配装（TeamMatcher.resolveSlots 解析结果的契约镜像，2026-09-10 r8.5）。
     *
     * 与旧的「压缩精灵名列表」不同：**保长 6、下标 = 队伍槽序号**，随机槽以
     * [isRandom] 占位（name 空）、空槽 name 空且 isRandom=false，不再因随机/空槽
     * 丢弃元素导致后续槽位整体错位（历史缺陷根因②）。
     */
    data class TeamSlotData(
        val index: Int,
        val name: String = "",
        val form: String = "",
        val formId: String = "",
        val isRandom: Boolean = false,
        val nature: String = "",
        val ivs: List<Int> = List(6) { 0 },
        val skills: List<String> = emptyList(),
        val bloodlineType: String? = null,
        val bloodlineElement: String? = null,
    ) {
        /** 空槽（既无精灵绑定也非随机占位）。 */
        val isBlank: Boolean get() = name.isBlank() && !isRandom
    }

    /** 队伍匹配数据类。 */
    data class TeamMatch(
        val teamId: String,
        val teamName: String,
        val matchCount: Int,
        val totalRecognized: Int,
        val confidence: Double,
        val confidenceDisplay: String,
        /** 队伍 6 槽的槽级真实配装（保长 6，下标 = 槽序号；随机/空槽以标记占位不压缩）。 */
        val slots: List<TeamSlotData> = emptyList(),
        /** 共鸣魔法名称（MainActivity 按 resonanceMagicItemId 反查；空 = 无共鸣/未配置）。 */
        val resonanceMagicName: String = "",
    )

    /** 当前正在编辑的槽位（side, index） */
    private var editingSide = SIDE_MY
    private var editingIndex = 0

    /**
     * 阵容确认回调：result 态点「确认」时触发（ADR-032 两次确认的第一步），
     * 携带编辑后的完整 12 槽数据——语义 = 用户已确认阵容修正完毕，
     * 宿主据此自动触发首发分析（starter_analysis），分析文案经
     * `lead_analysis` 载荷下发给本面板 lead 态呈现。
     */
    var onAnalyzeLineup: ((String) -> Unit)? = null

    /** 取消回调 */
    var onCancel: (() -> Unit)? = null

    /**
     * 面板收起回调（`hide()` 实际移除窗口后触发，含「好的」/关闭/取消/宿主收起）。
     *
     * 为什么需要（ADR-183 批1/批4）：阶段机把「首发面板不在屏」当作 `starter → battle`
     * 迁移的必要条件，而「好的」是**面板自行把窗口摘掉**、不经过宿主 `hideLineupPanel()`——
     * 没有本回调时阶段机会永远认为面板占着屏，战斗浮窗永不显示。
     */
    var onHidden: (() -> Unit)? = null

    fun isShown() = shown

    // ── 显示 / 隐藏 ──────────────────────────────────────────

    /** 显示面板并刷新数据。已显示时仅更新内容（幂等）。 */
    fun show(payload: String) {
        try {
            val data = JSONObject(payload)
            val state = data.optString("state", "result")

            if (rootView == null) {
                buildView()
            }

            when (state) {
                "loading" -> {
                    stage = STAGE_LOADING
                    showLoading()
                }
                // 识别失败（2026-08-08）：显示失败原因，替代永久卡在「识别中…」
                "error" -> {
                    stage = STAGE_ERROR
                    showError(data.optString("message", context.getString(R.string.lineup_detect_failed)))
                }
                // 分析完成下发：仅更新 lead 态顶部建议文案，不动 12 槽数据/首发标记
                "lead_analysis" -> {
                    updateAnalysisHint(data.optString("analysisText", context.getString(R.string.lineup_analyze_unavailable_short)))
                    // ADR-255 D6（修订 ADR-253 D4）：**载荷到了才切 lead**。
                    // 旧实现（自动推进/确认）在本地先切 lead 再等文案 ⇒ 中间窗口无内容
                    // （桌面 2026-11-02 实机「整块只剩背景色」根因）。现在 stage 留 result，
                    // 阵容 UI 一直在，本分支到达才真正进入建议态。
                    if (stage != STAGE_LEAD) enterLead()
                }
                else -> {
                    val enteringResult = stage != STAGE_RESULT
                    stage = STAGE_RESULT
                    showResult(data)
                    // ADR-253：首次进入 result 态起 10s 计时（重复下发不重置，
                    // 否则协议帧一路刷新会把「自动进建议」永远推后）。
                    if (enteringResult) scheduleAutoAdvance()
                }
            }

            if (!shown) {
                // 2026-08-08 滚动修复：面板高度固定为屏幕 PANEL_HEIGHT_RATIO
                //（现 0.72，见常量注释的标定计算），内容区可滚动，
                // 底部按钮（取消/阵容分析/返回/确认）固定在面板底部始终可见可点
                //（小屏/内容多时不再被挤出屏幕外导致无法操作）。
                //
                // 2026-08-08 方向适配：用真实屏幕尺寸（currentWindowMetrics /
                // getRealMetrics）而非 resources.displayMetrics——后者是应用方向的
                // metrics，游戏横屏时应用若为竖屏，面板会按竖屏比例渲染在横屏
                // 游戏上，看起来「竖着」。真实尺寸始终跟随当前显示方向。
                val (sw, sh) = realScreenSize()
                // 实机 2026-11-02「首发面板点不了确定 / 面板跑到屏幕外」：方向错配时（应用配置
                // 竖屏、游戏横屏），`currentWindowMetrics` 可能给竖屏高度 ⇒ 0.72 算出的窗口比
                // 实际可视高度还高，底栏「取消/确认」被顶出屏外，用户点不到。
                // 钳制：短边当高、长边当宽（横屏游戏的正解），并按**可视短边**兜底限高，
                // 保证底栏永远在屏内；真·竖屏场景下等价于原行为。
                val shortSide = minOf(sw, sh)
                val longSide = maxOf(sw, sh)
                val screenW = longSide
                val screenH = shortSide
                val winW = (screenW * PANEL_WIDTH_RATIO).toInt()
                // 底栏（取消/确认）约 56dp，加圆角内边距 ≈ 72dp；高度上限 = 可视高 − 该余量。
                val density = context.resources.displayMetrics.density
                val footerReserve = (72 * density).toInt()
                val winH = minOf(
                    (screenH * PANEL_HEIGHT_RATIO).toInt(),
                    screenH - footerReserve,
                )
                Log.i("LineupSelectionPanel",
                    "show() 窗口尺寸: raw=${sw}x${sh} 采用=${screenW}x${screenH} " +
                        "-> win=${winW}x${winH} (wRatio=$PANEL_WIDTH_RATIO, hRatio=$PANEL_HEIGHT_RATIO)")
                val params = WindowManager.LayoutParams(
                    // 2026-08-30 窄条自适应：收窄为 PANEL_WIDTH_RATIO 屏宽并居中，
                    // 避开左右标定识别区（左名字 0~22%、右名字 80~100%、左右头像 ≈6%/≈90%）；
                    // 高度 PANEL_HEIGHT_RATIO 让上下留白，避开顶部/底部游戏信息区。
                    winW,
                    winH,
                    WindowManager.LayoutParams.TYPE_APPLICATION_OVERLAY,
                    // FLAG_NOT_TOUCH_MODAL：面板边界外的触摸放行给游戏（缺它 overlay 会吞全屏点击）
                    WindowManager.LayoutParams.FLAG_NOT_FOCUSABLE or
                        WindowManager.LayoutParams.FLAG_NOT_TOUCH_MODAL,
                    PixelFormat.TRANSLUCENT
                ).apply {
                    gravity = Gravity.CENTER
                }
                windowManager.addView(rootView, params)
                shown = true
            }

            // 折叠态下收到新载荷：保持折叠外观（stage 刷新会把容器重新置 VISIBLE，需再压回）
            if (isCollapsed) {
                resultContainer?.visibility = View.GONE
                editContainer?.visibility = View.GONE
            }
        } catch (e: Exception) {
            // 载荷解析失败时静默（不显示面板），避免识别链路崩溃
            e.printStackTrace()
        }
    }

    /** 隐藏面板（幂等）。 */
    /** 面板是否在屏（宿主「已开始对局不得重渲染」保护用，2026-10-24）。 */
    val isShowing: Boolean
        get() = shown

    /**
     * 是否已进入「首发建议」态（ADR-255 D7）。
     *
     * 宿主据此判断「建议已呈现、可让位给战斗面板」——只在 lead 态自动退场，
     * result 态（用户还在选阵容）一律不抢。
     */
    val isLeadStage: Boolean
        get() = shown && stage == STAGE_LEAD

    fun hide() {        stopAnalysisAnimation()
        cancelAutoAdvance()
        analysisPending = false
        analysisTimeoutHandler.removeCallbacks(analysisTimeoutRunnable)
        if (!shown) return
        rootView?.let { v ->
            try {
                windowManager.removeView(v)
            } catch (_: Exception) {
                // View 可能已被移除，忽略
            }
        }
        shown = false
        // 折叠态复位：下次 show 以展开态出现（rootView 已缓存，内边距/箭头需还原）
        if (isCollapsed) {
            isCollapsed = false
            rootView?.setPadding(dp(18), dp(14), dp(18), dp(14))
            resultContainer?.visibility = View.VISIBLE
            titleToggleArrow?.text = "▾"
        }
        // 宿主据此登记「面板不在屏」（ADR-183：starter→battle 迁移的必要条件之一）。
        onHidden?.invoke()
    }

    // ── 状态切换 ────────────────────────────────────────────

    /** 识别中：显示 loading 占位。 */
    private fun showLoading() {
        isEditing = false  // 阶段切换退出编辑态（防 isEditing 残留导致槽位不可点）
        cancelAutoAdvance()
        headerTitle?.text = context.getString(R.string.lineup_title_detecting)
        stopAnalysisAnimation()
        analysisHint?.visibility = View.GONE
        editContainer?.visibility = View.GONE
        resultContainer?.visibility = View.VISIBLE
        loadingHint?.visibility = View.VISIBLE
        // 识别中隐藏队伍匹配列表（识别完成 showResult 再展示）
        teamMatchContainer?.visibility = View.GONE
        // 识别中隐藏「敌方阵容不可见」开关（识别完成 showResult 再按推断值显示）
        enemyHiddenToggle?.visibility = View.GONE
        // 识别中：我方/对方 6 槽均为加载占位，两个区块还原可见、敌方占位文案隐藏
        applyMyAreaForMatches(false)
        applyEnemyHiddenDisplay(false)
        // 调试区识别中不存在结果，折叠隐藏
        debugContainer?.visibility = View.GONE
        // 12 槽置灰
        for (i in 0 until 6) {
            refreshChip(myChips[i], context.getString(R.string.lineup_detecting))
            refreshChip(enemyChips[i], context.getString(R.string.lineup_detecting))
        }
        setFocusable(false)
        updateFooter()
    }

    /** 识别失败：显示失败原因（2026-08-08，替代永久卡在「识别中…」）。 */
    private fun showError(message: String) {
        isEditing = false  // 阶段切换退出编辑态（防 isEditing 残留导致槽位不可点）
        cancelAutoAdvance()
        headerTitle?.text = context.getString(R.string.lineup_detect_failed)
        stopAnalysisAnimation()
        analysisHint?.visibility = View.GONE
        editContainer?.visibility = View.GONE
        resultContainer?.visibility = View.VISIBLE
        teamMatchContainer?.visibility = View.GONE
        enemyHiddenToggle?.visibility = View.GONE
        applyMyAreaForMatches(false)
        applyEnemyHiddenDisplay(false)
        debugContainer?.visibility = View.GONE
        loadingHint?.apply {
            text = message
            setTextColor(palette.error.toArgb())  // 红色错误文案
            visibility = View.VISIBLE
        }
        for (i in 0 until 6) {
            refreshChip(myChips[i], "—")
            refreshChip(enemyChips[i], "—")
        }
        setFocusable(false)
        updateFooter()
    }

    /** 识别完成：刷新双方数据 + 精灵列表。 */
    private fun showResult(data: JSONObject) {
        isEditing = false  // 阶段切换退出编辑态（防 isEditing 残留导致槽位不可点）
        // ADR-255 B35（桌面 `0692d434e` 同口径）：**视觉推测要标注**——载荷不带
        // `protocolSourced` 时名单来自视觉（协议名单未到 / 采集未运行），名字可能不准。
        // 形态差异：桌面用顶部警示条，Android 用页头后缀（面板是程序化 View，不新增行高）。
        val protocolSourced = data.optBoolean("protocolSourced", false)
        headerTitle?.text = if (protocolSourced) {
            context.getString(R.string.lineup_title_recognized)
        } else {
            context.getString(R.string.lineup_title_visual)
        }
        stopAnalysisAnimation()
        analysisHint?.visibility = View.GONE
        readLineup(data.optJSONArray("myLineup"), myNames, myData, myNicknames, myConfidences)
        readLineup(data.optJSONArray("enemyLineup"), enemyNames, enemyData, enemyNicknames, enemyConfidences)
        // 精灵列表（宿主传入，供编辑搜索）
        data.optJSONArray("petList")?.let { arr ->
            if (arr.length() > 0) {
                petList.clear()
                for (i in 0 until arr.length()) petList.add(arr.optString(i, ""))
            }
        }
        editContainer?.visibility = View.GONE
        resultContainer?.visibility = View.VISIBLE
        loadingHint?.visibility = View.GONE
        // 队伍匹配候选列表（§队伍匹配）：解析载荷中的 teamMatches JSON 数组，
        // 构建按置信度排序的候选队伍列表；默认自动选中置信度最高的队伍（index 0）。
        parseAndBuildTeamMatches(data.optJSONArray("teamMatches"))
        refreshAllChips()
        setFocusable(false)
        // 我方区块可见性：队伍匹配命中 → 候选卡片（隐藏我方 6 槽）；否则回退识别 6 槽
        applyMyAreaForMatches(teamMatches.isNotEmpty())
        // 阶段六 v1.3 + §4.2：敌方槽位可见性推断。
        // 段位（正交维度 Tier）为主要判定来源：
        //   - tier=master_below → 敌方不可见（大师以下，敌方头像区纯背景）
        //   - tier=master_above → 敌方可见（大师以上，敌方头像区显示精灵卡片）
        //   - tier=unknown     → 回退到 Flutter 下发的 enemyHidden 推断值
        // 自动模式（tier 已判定 master_below/master_above）隐藏手动勾选框——段位已由
        // 识别自动判定，无需再人工标注；仅 tier=unknown（段位未判定的手动回退）才展示开关。
        val tier = data.optString("tier", "unknown")
        val initialHidden = when (tier) {
            "master_below" -> true
            "master_above" -> false
            else -> data.optBoolean("enemyHidden", false)
        }
        enemyHidden = initialHidden
        enemyHiddenToggle?.apply {
            isChecked = initialHidden
            // 仅手动回退（tier=unknown）时显示勾选框；自动判定时不显示（2026-08-31）
            visibility = if (tier == "unknown") View.VISIBLE else View.GONE
        }
        applyEnemyHiddenDisplay(enemyHidden)
        // 底部调试区（2026-08-30）：快照双方 12 只精灵「形态名 + 昵称」识别结果，
        // 供开发阶段评估识别效果；默认折叠，独立于我方 teamMatch 选中态。
        snapshotDebugData(data.optJSONArray("myLineup"), debugMyPrimary, debugMySecondary)
        snapshotDebugData(data.optJSONArray("enemyLineup"), debugEnemyPrimary, debugEnemySecondary)
        debugExpanded = false
        debugToggleArrow?.text = "▸"
        debugBody?.visibility = View.GONE
        refreshDebugBody()
        debugContainer?.visibility = View.VISIBLE
        renderTierBadge(data.optJSONObject("tierBadge"))
        updateFooter()
    }

    /**
     * 渲染段位徽章行（2026-11-03）。
     *
     * 实际实现效果：左右各一块「徽章裁剪图 + 档位名 + 小级 + 可信度点」；
     * `source=none`（未开截屏权限 / 非首发场景）时显示一行灰字说明，
     * **不显示任何推测值**。色值（#RRGGBB / H / S）以小字附在名称后，
     * 便于用户肉眼核对「颜色 ↔ 档位」是否真的对上（这正是本轮要验证的东西）。
     */
    private fun renderTierBadge(data: org.json.JSONObject?) {
        val row = tierBadgeRow ?: return
        row.removeAllViews()
        if (data != null && data.optString("source") == "pending") {
            row.addView(TextView(context).apply {
                text = context.getString(R.string.lineup_tier_detecting)
                textSize = sText(10f)
                setTextColor(palette.textTertiary.toArgb())
            })
            row.visibility = View.VISIBLE
            return
        }
        if (data == null || data.optString("source") != "screenshot") {
            val note = data?.optString("note").orEmpty().ifBlank { context.getString(R.string.lineup_tier_unknown) }
            row.addView(TextView(context).apply {
                text = context.getString(R.string.lineup_tier, note)
                textSize = sText(10f)
                setTextColor(palette.textTertiary.toArgb())
            })
            row.visibility = View.VISIBLE
            return
        }
        fun sideView(sideKey: String, sideLabel: String): View {
            val obj = data.optJSONObject(sideKey)
            val box = LinearLayout(context).apply {
                orientation = LinearLayout.HORIZONTAL
                gravity = android.view.Gravity.CENTER_VERTICAL
                layoutParams = LinearLayout.LayoutParams(0, LinearLayout.LayoutParams.WRAP_CONTENT, 1f)
            }
            val icon = android.widget.ImageView(context).apply {
                layoutParams = LinearLayout.LayoutParams(sdp(34), sdp(34))
                scaleType = android.widget.ImageView.ScaleType.FIT_CENTER
                val path = obj?.optString("cropPath").orEmpty()
                if (path.isNotBlank()) {
                    val bmp = runCatching { android.graphics.BitmapFactory.decodeFile(path) }.getOrNull()
                    if (bmp != null) setImageBitmap(bmp) else setBackgroundColor(palette.backgroundSecondary.toArgb())
                } else {
                    setBackgroundColor(palette.backgroundSecondary.toArgb())
                }
            }
            box.addView(icon)
            val text = LinearLayout(context).apply {
                orientation = LinearLayout.VERTICAL
                setPadding(sdp(6), 0, 0, 0)
            }
            val display = obj?.optString("display").orEmpty().ifBlank { context.getString(R.string.lineup_tier_unknown_short) }
            val calibrated = obj?.optBoolean("calibrated", false) == true
            text.addView(TextView(context).apply {
                this.text = "$sideLabel $display"
                textSize = sText(11f)
                setTypeface(typeface, android.graphics.Typeface.BOLD)
                setTextColor(
                    if (obj == null) palette.textTertiary.toArgb() else palette.textPrimary.toArgb()
                )
            })
            val detail = buildString {
                obj?.let {
                    append(it.optString("rgb")).append(" · H").append(it.optInt("hue"))
                        .append(" S").append(it.optInt("sat")).append("%")
                    append(if (calibrated) context.getString(R.string.lineup_calibrated) else context.getString(R.string.lineup_uncalibrated))
                }
            }
            if (detail.isNotBlank()) {
                text.addView(TextView(context).apply {
                    this.text = detail
                    textSize = sText(9f)
                    setTextColor(palette.textTertiary.toArgb())
                })
            }
            box.addView(text)
            return box
        }
        row.addView(sideView("my", context.getString(R.string.overlay_side_my)))
        row.addView(sideView("enemy", context.getString(R.string.overlay_side_enemy)))
        row.visibility = View.VISIBLE
    }

    // ── 阶段切换：进入首发分析 ──────────────────────────────

    /**
     * 进入首发分析（lead 态）：由 result 态「确认」按钮触发。
     * 触发前已回调 [onAnalyzeLineup]（宿主自动触发 starter_analysis），
     * 面板本地切换到 lead 态（数据已在 myData/enemyData 中，无需重新下发）；
     * 顶部建议区先显示「正在分析…」动态等待，分析完成后经 show 下发文案。
     *
     * ADR-032：本态为纯参考呈现——chip 点击无效（无首发标记交互），
     * 底部仅「好的」按钮收起面板；实际双方首发以进入战斗后场上头像识别为准。
     */
    private fun enterLead() {
        stage = STAGE_LEAD
        cancelAutoAdvance()  // 已进建议态，计时作废（确认与自动推进同一终点）
        analysisPending = false
        analysisTimeoutHandler.removeCallbacks(analysisTimeoutRunnable)
        isEditing = false  // 阶段切换退出编辑态（防 isEditing 残留导致槽位不可点）
        headerTitle?.text = context.getString(R.string.lineup_analyze_section)
        editContainer?.visibility = View.GONE
        resultContainer?.visibility = View.VISIBLE
        teamMatchContainer?.visibility = View.GONE   // 分析态隐藏队伍匹配列表
        enemyHiddenToggle?.visibility = View.GONE    // 分析态隐藏不可见开关（阵容已确认）
        applyMyAreaForMatches(false)                  // 分析态：展示已确认的我方网格
        applyEnemyHiddenDisplay(enemyHidden)          // 按确认的敌方可见性显示（或占位）
        debugContainer?.visibility = View.GONE        // 分析态隐藏调试区
        analysisHint?.visibility = View.VISIBLE
        startAnalysisAnimation()
        refreshAllChips()
        setFocusable(false)
        updateFooter()
    }

    /** 分析完成：停止等待动画并显示建议文案。 */
    private fun updateAnalysisHint(text: String) {
        stopAnalysisAnimation()
        analysisHint?.text = text
        analysisHint?.visibility = View.VISIBLE
    }

    // ── 自动进建议（ADR-253） ────────────────────────────────

    /** result 态起算 10s；重复调用会重置（仅阶段真正切换时调用，见 show()）。 */
    private fun scheduleAutoAdvance() {
        cancelAutoAdvance()
        autoAdvancePending = true
        autoAdvanceHandler.postDelayed(autoAdvanceRunnable, AUTO_ADVANCE_MS)
    }

    private fun cancelAutoAdvance() {
        autoAdvancePending = false
        autoAdvanceHandler.removeCallbacks(autoAdvanceRunnable)
    }

    /**
     * 到时动作 = 与「确认」按钮**同一条通道**（onAnalyzeLineup），但不本地切 lead
     * （ADR-255 D6：等 `lead_analysis` 载荷到达才切，避免空面板）。
     */
    private val autoAdvanceRunnable = Runnable {
        autoAdvancePending = false
        if (!shown || stage != STAGE_RESULT || isEditing) return@Runnable
        Log.i(
            "LineupSelectionPanel",
            "result 态停留 ${AUTO_ADVANCE_MS}ms → 自动请求首发建议（ADR-253/255 D6）",
        )
        requestLeadAnalysis()
    }

    /**
     * 请求首发分析（确认按钮与自动推进共用；ADR-255 D6）：
     * 只发载荷 + 起等待动画，**stage 仍留 result**（阵容 UI 一直在），
     * `lead_analysis` 到达后由 [parseAndShow] 切 lead；超时未到则兜底进入并给「请重试」。
     */
    private fun requestLeadAnalysis() {
        cancelAutoAdvance()
        analysisPending = true
        startAnalysisAnimation()
        // 2026-11-27：点击可验证证据（用户要求「问题要能日志验证」）——确认按钮点了是否
        // 真的走到这里、回调有没有接线，一眼可判（旧实现点了没反应时日志零线索）。
        Log.i(
            "LineupSelectionPanel",
            "确认/自动推进：触发首发分析 stage=$stage isEditing=$isEditing " +
                "回调已接线=${onAnalyzeLineup != null}",
        )
        onAnalyzeLineup?.invoke(buildConfirmPayload())
        analysisTimeoutHandler.removeCallbacks(analysisTimeoutRunnable)
        analysisTimeoutHandler.postDelayed(analysisTimeoutRunnable, ANALYSIS_TIMEOUT_MS)
    }

    /** 分析超时兜底：宿主异常/推送丢失时不把用户永久卡在 result 态。 */
    private val analysisTimeoutRunnable = Runnable {
        if (!analysisPending || stage == STAGE_LEAD) return@Runnable
        Log.w("LineupSelectionPanel", "首发分析 ${ANALYSIS_TIMEOUT_MS}ms 未回推 ⇒ 兜底进入建议态")
        analysisPending = false
        updateAnalysisHint(context.getString(R.string.lineup_analyze_timeout))
        enterLead()
    }

    /** 分析中动态等待效果：「正在分析…」三点轮询（200ms）。 */
    private fun startAnalysisAnimation() {
        analysisAnimRunning = true
        analysisDotCount = 0
        val handler = analysisAnimHandler ?: Handler(Looper.getMainLooper()).also {
            analysisAnimHandler = it
        }
        handler.removeCallbacksAndMessages(null)
        handler.post(object : Runnable {
            override fun run() {
                if (!analysisAnimRunning) return
                analysisDotCount = (analysisDotCount % 3) + 1
                val dots = buildString { repeat(analysisDotCount) { append(".") } }
                analysisHint?.text = context.getString(R.string.lineup_analyzing, dots)
                handler.postDelayed(this, 200)
            }
        })
    }

    private fun stopAnalysisAnimation() {
        analysisAnimRunning = false
        analysisAnimHandler?.removeCallbacksAndMessages(null)
    }

    /**
     * 按阶段刷新底部按钮（ADR-032 两次确认）：
     * - loading：「取消」/「确认」（loading 时右按钮禁用）
     * - result：「取消」/「确认」→ 回调 [onAnalyzeLineup] + 进入 lead 态
     * - lead：「好的」（唯一按钮，收起面板；左按钮隐藏）
     * - error：「取消」/「关闭」
     */
    private fun updateFooter() {
        val left = footerLeft ?: return
        val right = footerRight ?: return
        when (stage) {
            STAGE_LEAD -> {
                // 首发分析纯参考呈现：仅「好的」收起，无其他操作。
                left.visibility = View.GONE
                right.text = context.getString(R.string.lineup_ok)
                right.isEnabled = true
                right.setOnClickListener { hide() }
            }
            STAGE_ERROR -> {
                left.visibility = View.VISIBLE
                // 识别失败：仅提供关闭（重新点悬浮球重试）
                left.text = context.getString(R.string.lineup_cancel)
                left.isEnabled = true
                left.setOnClickListener {
                    onCancel?.invoke()
                    hide()
                }
                right.text = context.getString(R.string.lineup_close)
                right.isEnabled = true
                right.setOnClickListener { hide() }
            }
            else -> {
                left.visibility = View.VISIBLE
                left.text = context.getString(R.string.lineup_cancel)
                left.isEnabled = true
                left.setOnClickListener {
                    onCancel?.invoke()
                    hide()
                }
                right.text = context.getString(R.string.lineup_confirm)
                // loading 阶段数据未就绪，右按钮禁用
                right.isEnabled = stage == STAGE_RESULT
                right.setOnClickListener {
                    // 诊断留痕（2026-11-02 实机「确定没法点击」）：区分触摸未送达 vs 处理失败。
                    Log.i("LineupSelectionPanel", "确认按钮被点击（stage=$stage enabled=${right.isEnabled}）")
                    // 两次确认第一步：确认阵容 → 请求首发分析（ADR-032 S2a）。
                    // ADR-255 D6：不本地切 lead，等 `lead_analysis` 载荷（防空面板）。
                    requestLeadAnalysis()
                }
            }
        }
    }

    // ── 队伍匹配 ────────────────────────────────────────────

    /**
     * 解析载荷中的 teamMatches JSON 数组，构建候选队伍列表 UI。
     *
     * 载荷结构（由 MainActivity.buildLineupPanelPayload 构造）：
     * ```json
     * [{"teamId":"...","teamName":"雷暴队","matchCount":5,"totalRecognized":6,
     *   "confidence":0.83,"confidenceDisplay":"83%","resonanceMagicName":"光合治愈",
     *   "slots":[{"index":0,"name":"乌拉塔","form":"极夜的样子","formId":"...","isRandom":false,
     *             "nature":"保守","ivs":[31,...6],"skills":["..."],"bloodlineType":"","bloodlineElement":""}, ...]}, ...]
     * ```
     * `slots` 为槽级真实配装（**保长 6、下标 = 槽序号**；随机槽 isRandom=true 且 name 空、
     * 空槽 name 空且 isRandom=false）——替代旧的压缩 `petNames` 列表，修复含随机/空槽时
     * 后续槽位整体错位（2026-09-10 r8.5）。
     *
     * UI 呈现：标题行「匹配队伍（N 支）」+ 每支队伍一行（排名 + 队伍名 + 置信度 + 命中数），
     * 点击选中后自动填充我方 6 槽并刷新 chips。
     * 默认选中置信度最高的队伍（index 0）；无匹配时隐藏整个容器。
     */
    private fun parseAndBuildTeamMatches(arr: JSONArray?) {
        teamMatches.clear()
        selectedTeamMatchIndex = -1
        teamMatchContainer?.removeAllViews()
        teamMatchContainer?.visibility = View.GONE

        if (arr == null || arr.length() == 0) return

        // 解析 JSON → TeamMatch 列表（已按置信度降序，与 TeamMatcher 输出一致）
        for (i in 0 until arr.length()) {
            val obj = arr.optJSONObject(i) ?: continue
            // 槽级真实配装（2026-09-10 r8.5）：保长 6、下标 = 槽序号（不再压缩），
            // 逐槽读 name/form/formId/isRandom/nature/ivs/skills/bloodline*。
            val slotsArr = obj.optJSONArray("slots")
            val slots = (0 until 6).map { idx ->
                val s = slotsArr?.optJSONObject(idx)
                if (s == null) {
                    TeamSlotData(index = idx)
                } else {
                    val ivsArr = s.optJSONArray("ivs")
                    val skillsArr = s.optJSONArray("skills")
                    TeamSlotData(
                        index = s.optInt("index", idx),
                        name = s.optString("name", ""),
                        form = s.optString("form", ""),
                        formId = s.optString("formId", ""),
                        isRandom = s.optBoolean("isRandom", false),
                        nature = s.optString("nature", ""),
                        ivs = (0 until 6).map { d -> ivsArr?.optInt(d, 0) ?: 0 },
                        skills = buildList {
                            if (skillsArr != null) for (k in 0 until skillsArr.length()) add(skillsArr.optString(k, ""))
                        },
                        bloodlineType = s.optString("bloodlineType", "").takeIf { it.isNotBlank() },
                        bloodlineElement = s.optString("bloodlineElement", "").takeIf { it.isNotBlank() },
                    )
                }
            }
            teamMatches.add(
                TeamMatch(
                    teamId = obj.optString("teamId", ""),
                    teamName = obj.optString("teamName", context.getString(R.string.lineup_unknown_team)),
                    matchCount = obj.optInt("matchCount", 0),
                    totalRecognized = obj.optInt("totalRecognized", 6),
                    confidence = obj.optDouble("confidence", 0.0),
                    confidenceDisplay = obj.optString("confidenceDisplay", "0%"),
                    slots = slots,
                    resonanceMagicName = obj.optString("resonanceMagicName", ""),
                )
            )
        }

        if (teamMatches.isEmpty()) {
            // 无匹配：隐藏候选列表，回退展示识别的我方 6 槽
            applyMyAreaForMatches(false)
            return
        }

        // 标题行
        val titleRow = TextView(context).apply {
            text = context.getString(R.string.lineup_matched_teams, teamMatches.size)
            textSize = sText(12f)
            setTextColor(palette.textTertiary.toArgb())
            setPadding(0, sdp(6), 0, sdp(4))
        }
        teamMatchContainer?.addView(titleRow)

        // 每支队伍一行：排名 + 队伍名 + 置信度 + 命中数
        teamMatches.forEachIndexed { index, match ->
            val row = buildTeamMatchRow(index, match)
            teamMatchContainer?.addView(row)
        }

        // 默认选中置信度最高的队伍
        selectTeamMatch(0)
        teamMatchContainer?.visibility = View.VISIBLE
        applyMyAreaForMatches(true)
    }

    /**
     * 构建单个队伍匹配行（排名 + 队伍名 + 匹配度/共鸣魔法两行）——卡片化候选阵容。
     *
     * 结构：`[排名] | [队伍名(加粗)] / [命中 6/6 83% · 共鸣：光合治愈]`
     *
     * 选中态：左侧竖条品牌色 + 队伍名白色加粗 + 详情品牌色 + 背景品牌色 8%。
     * 未选中态：左侧竖条透明 + 队伍名 TextSecondary + 详情 TextTertiary + 背景透明。
     * 点击仅更新高亮（[selectTeamMatch]），不再填充我方槽位（2026-08-30）。
     */
    private fun buildTeamMatchRow(index: Int, match: TeamMatch): LinearLayout {
        val isSelected = index == selectedTeamMatchIndex
        return LinearLayout(context).apply {
            orientation = LinearLayout.HORIZONTAL
            gravity = Gravity.CENTER_VERTICAL
            setPadding(sdp(8), sdp(6), sdp(8), sdp(6))
            // 选中态背景：品牌色 8% 透明度
            background = roundedRect(
                if (isSelected) palette.primary.copy(alpha = 0.08f).toArgb()
                else Color.TRANSPARENT,
                sdpFloat(6f), null
            )
            setOnClickListener { selectTeamMatch(index) }

            // 排名数字（1/2/3…）
            val rank = TextView(context).apply {
                text = "${index + 1}"
                textSize = sText(12f)
                typeface = Typeface.DEFAULT_BOLD
                setTextColor(
                    if (isSelected) palette.primary.toArgb()
                    else palette.textTertiary.toArgb()
                )
                setPadding(0, 0, sdp(8), 0)
                width = sdp(20)
            }
            addView(rank)

            // 中部两行：队伍名 + 匹配度/共鸣魔法
            val mid = LinearLayout(context).apply {
                orientation = LinearLayout.VERTICAL
            }
            val name = TextView(context).apply {
                text = match.teamName
                textSize = sText(13f)
                typeface = if (isSelected) Typeface.DEFAULT_BOLD else Typeface.DEFAULT
                setTextColor(
                    if (isSelected) palette.textPrimary.toArgb() else palette.textSecondary.toArgb()
                )
                setSingleLine(true)
            }
            mid.addView(name)
            // 详情行：命中数+置信度；有共鸣魔法时追加「· 共鸣：xxx」
            val detail = TextView(context).apply {
                val resonance = if (match.resonanceMagicName.isNotBlank())
                    context.getString(R.string.lineup_resonance, match.resonanceMagicName) else ""
                text = "${match.matchCount}/${match.totalRecognized} ${match.confidenceDisplay}$resonance"
                textSize = sText(10f)
                setSingleLine(true)
                setTextColor(
                    if (isSelected) palette.primary.toArgb()
                    else palette.textTertiary.toArgb()
                )
            }
            mid.addView(detail)
            // mid 占满剩余宽度（detail 过长时靠 ellipsize 截断）
            addView(mid, LinearLayout.LayoutParams(0, LinearLayout.LayoutParams.WRAP_CONTENT, 1f))
        }
    }

    /**
     * 选中某支队伍：更新 [selectedTeamMatchIndex]，刷新候选列表高亮 + 替换我方 6 槽数据。
     *
     * 语义（2026-08-30 阵容卡片化改造）：
     * - 视觉上仅更新候选卡片的高亮边框（不改变槽位展示——我方槽位网格在命中时隐藏，
     *   节约面板空间）；候选卡片即我方主呈现。
     * - 内部仍把该队伍 6 槽写入 myData/myNames，供确认载荷（[buildConfirmPayload]）
     *   与首发分析消费，实现「匹配阵容 → 匹配配置」。
     * - 用户仍可点任意 chip 手动编辑（回退展示识别槽位时）；编辑不会回写队伍卡片。
     *
     * @param index 候选队伍索引（0-based）
     */
    private fun selectTeamMatch(index: Int) {
        if (index < 0 || index >= teamMatches.size) return
        selectedTeamMatchIndex = index

        // 刷新候选列表高亮（重建所有行的选中态）
        teamMatchContainer?.let { container ->
            for (i in 0 until container.childCount) {
                val child = container.getChildAt(i)
                if (child is LinearLayout && i > 0) {
                    // 跳过标题行（index 0 = TextView），从第 1 个子 View 开始是队伍行
                    val matchIndex = i - 1
                    if (matchIndex in teamMatches.indices) {
                        updateTeamMatchRowAppearance(child, matchIndex == index, teamMatches[matchIndex])
                    }
                }
            }
        }

        // 用选中队伍的槽级配装替换我方 6 槽（2026-09-10 r8.5：按槽对齐，不再压缩）。
        // 语义：保长 6、下标 = 队伍槽序号——随机槽保留 isRandom=true（chip 显示「随机」，
        // 供用户后续标定）、空槽 name 空（chip 显示「空」）；具体槽带出性格/个体/技能/血脉
        //（广场队伍库配置，作为引擎入参底座；广场无配置时字段为空）。
        // 所有槽 edited=false：它们是「底座」而非用户手工修正，供宿主按槽合并判定覆盖。
        val match = teamMatches[index]
        for (i in 0 until 6) {
            val slot = match.slots.getOrNull(i)
            val petName = slot?.name.orEmpty()
            val petForm = slot?.form.orEmpty()
            val isRandom = slot?.isRandom == true
            myData[i] = JSONObject()
                .put("name", petName)
                .put("form", petForm)
                .put("isRandom", isRandom)
                .put("formId", slot?.formId.orEmpty())
                .put("nature", slot?.nature.orEmpty())
                .put("ivs", JSONArray().apply { (slot?.ivs ?: emptyList<Int>()).forEach { put(it) } })
                .put("skills", JSONArray().apply { (slot?.skills ?: emptyList<String>()).forEach { put(it) } })
                .put("bloodlineType", slot?.bloodlineType.orEmpty())
                .put("bloodlineElement", slot?.bloodlineElement.orEmpty())
                .put("edited", false)
            myNames[i] = when {
                isRandom -> "随机"
                petName.isEmpty() -> "空"
                petForm.isEmpty() -> petName
                else -> "$petName·$petForm"
            }
            // 整队填充以队伍库为准：清除 OCR 昵称（后续接入队伍形态配置再带出）
            myNicknames[i] = null
        }
        // 刷新我方 chips（数据已替换，chip 重新渲染）
        refreshAllChips()
    }

    /**
     * 更新队伍匹配行的选中/未选中外观（避免重建整个行，仅改颜色和字体）。
     * 结构：child0=排名 TextView，child1=mid LinearLayout（child0=队伍名，child1=详情）。
     */
    private fun updateTeamMatchRowAppearance(row: LinearLayout, isSelected: Boolean, match: TeamMatch) {
        // 背景
        row.background = roundedRect(
            if (isSelected) palette.primary.copy(alpha = 0.08f).toArgb()
            else Color.TRANSPARENT,
            dpFloat(6), null
        )
        // rank（child 0）
        (row.getChildAt(0) as? TextView)?.setTextColor(
            if (isSelected) palette.primary.toArgb()
            else palette.textTertiary.toArgb()
        )
        // mid（child 1）= 两行：队伍名 + 详情
        (row.getChildAt(1) as? LinearLayout)?.let { mid ->
            (mid.getChildAt(0) as? TextView)?.apply {
                typeface = if (isSelected) Typeface.DEFAULT_BOLD else Typeface.DEFAULT
                setTextColor(
                    if (isSelected) palette.textPrimary.toArgb() else palette.textSecondary.toArgb()
                )
            }
            (mid.getChildAt(1) as? TextView)?.setTextColor(
                if (isSelected) palette.primary.toArgb()
                else palette.textTertiary.toArgb()
            )
        }
    }

    // ── 区块可见性（我方候选卡片 / 敌方不可见占位）─────────────────────

    /**
     * 我方区块可见性（2026-09-07 阶段四·改2：匹配到阵容时仍开放单只纠正）。
     * - matchFound=true：候选阵容卡片可见（推荐候选，整队填充），**同时保留我方 6 槽
     *   网格可见**——用户既可点候选卡片整队填充，也可点槽位 chip 逐只纠正。
     *   此前匹配命中时把网格 GONE（节约空间），导致「匹配到阵容就无法单只编辑」。
     * - matchFound=false：隐藏候选卡片，回退展示识别的我方 6 槽（本来就是可编辑的）。
     */
    private fun applyMyAreaForMatches(matchFound: Boolean) {
        teamMatchContainer?.visibility = if (matchFound) View.VISIBLE else View.GONE
        // 2026-09-07：匹配命中时也保留网格（可逐只纠正），不再 GONE。
        myGridContainer?.visibility = View.VISIBLE
    }

    /**
     * 敌方可见性：隐藏时以「敌方阵容不可见」占位文案替换 6 槽网格。
     * 开关（[enemyHiddenToggle]）的可见性由各阶段独立管理，不在此处改动。
     *
     * 2026-09-07 阶段四·改2：隐藏态占位文案可点击（见 [enemyHiddenPlaceholder] 绑定），
     * 点击后经 [revealEnemyGrid] 临时展示敌方 6 槽供逐只手动补全——大师以下敌方虽不可见，
     * 但用户可能从他处知晓敌方精灵（历史对战/侦察），需要能手动录入。
     * 注意：此展示仅用于编辑，不改变 [enemyHidden] 语义（确认载荷仍按 enemyHidden=true 上报）。
     */
    private fun applyEnemyHiddenDisplay(hidden: Boolean) {
        enemyGridContainer?.visibility = if (hidden) View.GONE else View.VISIBLE
        enemyHiddenPlaceholder?.visibility = if (hidden) View.VISIBLE else View.GONE
    }

    /** 敌方不可见时的手动补全入口：临时展示敌方 6 槽网格（隐藏占位），供逐只编辑。 */
    private fun revealEnemyGrid() {
        enemyGridContainer?.visibility = View.VISIBLE
        enemyHiddenPlaceholder?.visibility = View.GONE
    }

    // ── 底部可折叠调试区（2026-08-30）──────────────────────────

    /**
     * 构建底部调试区骨架（标题行 + 可折叠 body）。
     * - 标题行：点击切换折叠展开，右侧箭头 ▸/▾ 指示状态。
     * - body：双方 12 只精灵识别结果，[showResult] 时经 [refreshDebugBody] 填充。
     */
    private fun buildDebugContainer(): LinearLayout {
        val container = LinearLayout(context).apply {
            orientation = LinearLayout.VERTICAL
            visibility = View.GONE
        }
        // 标题行（收起/展开开关）
        val header = LinearLayout(context).apply {
            orientation = LinearLayout.HORIZONTAL
            gravity = Gravity.CENTER_VERTICAL
            setPadding(0, sdp(12), 0, sdp(4))
            isClickable = true
            setOnClickListener { toggleDebug() }
        }
        val title = TextView(context).apply {
            text = context.getString(R.string.lineup_debug_title)
            textSize = sText(12f)
            setTextColor(palette.textTertiary.toArgb())
        }
        header.addView(title, LinearLayout.LayoutParams(0, LinearLayout.LayoutParams.WRAP_CONTENT, 1f))
        val arrow = TextView(context).apply {
            text = "▸"
            textSize = sText(12f)
            setTextColor(palette.textTertiary.toArgb())
            gravity = Gravity.CENTER
        }
        this.debugToggleArrow = arrow
        header.addView(arrow, LinearLayout.LayoutParams(sdp(22), sdp(24)))
        container.addView(header)
        // body（折叠态默认隐藏）
        val body = LinearLayout(context).apply {
            orientation = LinearLayout.VERTICAL
            visibility = View.GONE
        }
        this.debugBody = body
        container.addView(body)
        this.debugContainer = container
        return container
    }

    /** 展开/折叠调试区（标题行轻点触发）。 */
    private fun toggleDebug() {
        debugExpanded = !debugExpanded
        debugBody?.visibility = if (debugExpanded) View.VISIBLE else View.GONE
        debugToggleArrow?.text = if (debugExpanded) "▾" else "▸"
    }

    /** 重填调试区 body：双方各一张 2×3 小网格（形态名 + 昵称小字）。 */
    private fun refreshDebugBody() {
        val body = debugBody ?: return
        body.removeAllViews()
        body.addView(debugSectionLabel(context.getString(R.string.lineup_my_recognized)))
        body.addView(buildDebugGrid(SIDE_MY))
        body.addView(debugSectionLabel(context.getString(R.string.lineup_enemy_recognized)))
        body.addView(buildDebugGrid(SIDE_ENEMY))
    }

    private fun debugSectionLabel(text: String): TextView {
        return TextView(context).apply {
            this.text = text
            textSize = sText(11f)
            setTextColor(palette.textTertiary.toArgb())
            setPadding(0, sdp(6), 0, sdp(2))
        }
    }

    /**
     * 构建单侧调试小网格（2 行 × 3 列）。
     * 每格两行：上行「形态名」（primary），下行「昵称」（secondary，无则「—」）。
     */
    private fun buildDebugGrid(side: Int): LinearLayout {
        val grid = LinearLayout(context).apply {
            orientation = LinearLayout.VERTICAL
        }
        val primary = if (side == SIDE_MY) debugMyPrimary else debugEnemyPrimary
        val secondary = if (side == SIDE_MY) debugMySecondary else debugEnemySecondary
        for (row in 0 until 2) {
            val rowView = LinearLayout(context).apply {
                orientation = LinearLayout.HORIZONTAL
            }
            for (col in 0 until 3) {
                val index = row * 3 + col
                val cell = buildDebugCell(primary[index], secondary[index])
                val lp = LinearLayout.LayoutParams(0, sdp(24), 1f)
                if (col > 0) lp.leftMargin = sdp(4)
                if (row > 0) lp.topMargin = sdp(4)
                rowView.addView(cell, lp)
            }
            grid.addView(rowView)
        }
        return grid
    }

    /** 调试单格：形态名（主）+ 昵称（副）。 */
    private fun buildDebugCell(primary: String, secondary: String?): LinearLayout {
        return LinearLayout(context).apply {
            orientation = LinearLayout.VERTICAL
            gravity = Gravity.CENTER_VERTICAL
            setPadding(sdp(4), sdp(2), sdp(4), sdp(2))
            background = roundedRect(palette.backgroundSecondary.toArgb(), sdpFloat(4f), null)
            addView(TextView(context).apply {
                text = primary
                textSize = sText(9f)
                setTextColor(palette.textPrimary.toArgb())
                maxLines = 1
                ellipsize = TextUtils.TruncateAt.END
            })
            addView(TextView(context).apply {
                text = secondary ?: "—"
                textSize = sText(8f)
                setTextColor(palette.secondary.toArgb())
                maxLines = 1
                ellipsize = TextUtils.TruncateAt.END
            })
        }
    }

    /** 从载荷快照调试区单侧识别数据（primary=形态名展示，secondary=昵称）。 */
    private fun snapshotDebugData(arr: JSONArray?, primary: Array<String>, secondary: Array<String?>) {
        for (i in 0 until 6) {
            if (arr != null && i < arr.length()) {
                val obj = arr.optJSONObject(i)
                val name = obj?.optString("name", "") ?: ""
                val form = obj?.optString("form", "") ?: ""
                primary[i] = when {
                    name.isEmpty() -> "空"
                    form.isEmpty() -> name
                    else -> "$name·$form"
                }
                secondary[i] = obj?.optString("nickname", "")?.takeIf { it.isNotBlank() }
            } else {
                primary[i] = "空"
                secondary[i] = null
            }
        }
    }

    // ── 数据解析 ────────────────────────────────────────────

    private fun readLineup(
        arr: JSONArray?,
        names: Array<String>,
        data: Array<JSONObject>,
        nicknames: Array<String?>,
        confidences: Array<Double?>,
    ) {
        for (i in 0 until 6) {
            if (arr != null && i < arr.length()) {
                val obj = arr.optJSONObject(i)
                // v1.1：随机精灵标记（isRandom=true ⟺ 该槽为随机占位、无确定精灵，name/form 恒空）。
                val isRandom = obj?.optBoolean("isRandom", false) ?: false
                val name = obj?.optString("name", "") ?: ""
                val form = obj?.optString("form", "") ?: ""
                data[i] = JSONObject()
                    .put("name", name)
                    .put("form", form)
                    .put("isRandom", isRandom)
                    // edited=false：识别结果不是用户手工修正（r8.5 按槽合并判定基线）
                    .put("edited", false)
                names[i] = when {
                    isRandom -> "随机"          // 随机占位（区别于「空」=识别失败/未填）
                    name.isEmpty() -> "空"
                    form.isEmpty() -> name
                    else -> "$name·$form"
                }
                nicknames[i] = if (isRandom) null
                    else obj?.optString("nickname", "")?.takeIf { it.isNotBlank() }
                // 槽位置信度（ADR-013 S1-2）：载荷缺省/解析失败 → null（不参与低置信高亮）。
                val conf = obj?.optDouble("confidence", Double.NaN)
                confidences[i] = if (conf != null && !conf.isNaN()) conf else null
            } else {
                data[i] = JSONObject().put("name", "").put("form", "").put("isRandom", false)
                    .put("edited", false)
                names[i] = "空"
                nicknames[i] = null
                confidences[i] = null
            }
        }
    }

    // ── 视图构建（纯代码，无 XML） ───────────────────────────

    private fun buildView() {
        val root = LinearLayout(context).apply {
            orientation = LinearLayout.VERTICAL
            setPadding(sdp(18), sdp(14), sdp(18), sdp(14))
            background = roundedRect(palette.surface.toArgb(), sdpFloat(14f), palette.divider.toArgb())
        }

        // 结果容器（识别中 / 识别结果 / 首发选择）
        // 2026-08-08 滚动修复：可变内容包进 ScrollView（weight=1 填满），
        // footerRow 固定在容器底部，任何屏幕尺寸下底部按钮都可见可点。
        val result = LinearLayout(context).apply { orientation = LinearLayout.VERTICAL }
        val contentScroll = ScrollView(context).apply {
            isVerticalScrollBarEnabled = true
            isScrollContainer = true
        }
        val content = LinearLayout(context).apply { orientation = LinearLayout.VERTICAL }
        loadingHint = TextView(context).apply {
            text = context.getString(R.string.lineup_detecting)
            textSize = sText(13f)
            setTextColor(palette.textTertiary.toArgb())
            setPadding(0, sdp(8), 0, sdp(8))
            visibility = View.GONE
        }
        content.addView(loadingHint)
        // 首发分析建议区（lead 态显示；初始「正在分析…」动态等待，分析完成下发文案）
        analysisHint = TextView(context).apply {
            text = context.getString(R.string.lineup_analyzing, "")
            textSize = sText(12f)
            setTextColor(palette.textTertiary.toArgb())
            setPadding(0, sdp(6), 0, sdp(6))
            visibility = View.GONE
        }
        content.addView(analysisHint)
        // ── 段位徽章行（2026-11-03 用户需求：首发面板呈现，供肉眼验证）──
        // 数据来自 TierBadgeDetector（首发整屏截图 → 徽章颜色判档 + 罗马数字小级）。
        // 无截屏权限时显示「段位未识别（需截屏权限）」——不猜（L1-019）。
        tierBadgeRow = LinearLayout(context).apply {
            orientation = LinearLayout.HORIZONTAL
            visibility = View.GONE
            setPadding(0, sdp(2), 0, sdp(6))
        }
        content.addView(tierBadgeRow)
        // ── 我方区块（2026-08-30 阵容卡片化改造）──────────────
        // 我方主呈现 = 队伍匹配候选卡片（teamMatchContainer）选中仅加边框高亮；
        // 匹配命中时隐藏我方 6 槽网格（myGridContainer），无匹配时回退展示识别槽位。
        val myArea = LinearLayout(context).apply {
            orientation = LinearLayout.VERTICAL
        }
        myArea.addView(sectionLabel("我方"))
        // 队伍匹配候选列表（result 态：识别完成后展示按置信度排序的已保存队伍）。
        teamMatchContainer = LinearLayout(context).apply {
            orientation = LinearLayout.VERTICAL
            visibility = View.GONE
        }
        myArea.addView(teamMatchContainer)
        val myGrid = LinearLayout(context).apply { orientation = LinearLayout.VERTICAL }
        addChipRows(myGrid, side = SIDE_MY)
        myArea.addView(myGrid)
        myGridContainer = myGrid
        content.addView(myArea)
        myAreaContainer = myArea

        // ── 对方区块 ────────────────────────────────────────
        // 保持现状槽位；敌方不可见时以占位文案替换 6 槽网格。
        val enemyArea = LinearLayout(context).apply {
            orientation = LinearLayout.VERTICAL
        }
        enemyArea.addView(sectionLabel("对方"))
        val enemyGrid = LinearLayout(context).apply { orientation = LinearLayout.VERTICAL }
        addChipRows(enemyGrid, side = SIDE_ENEMY)
        enemyArea.addView(enemyGrid)
        enemyGridContainer = enemyGrid
        // 敌方不可见占位文案（大师以下：替换敌方 6 槽）。
        // 2026-09-07 阶段四·改2：占位可点击 → [revealEnemyGrid] 临时展示敌方 6 槽，供逐只手动补全。
        enemyHiddenPlaceholder = TextView(context).apply {
            text = context.getString(R.string.lineup_enemy_hidden_toggle)
            textSize = sText(12f)
            setTextColor(palette.secondary.toArgb())
            setPadding(0, sdp(8), 0, sdp(8))
            visibility = View.GONE
            isClickable = true
            setOnClickListener { revealEnemyGrid() }
        }
        enemyArea.addView(enemyHiddenPlaceholder)
        // 阶段六 v1.3：大师以下段位判定手动标注 —「敌方阵容不可见」开关。
        // 勾选 = 大师以下（首发界面敌方阵容不可见，仅识别我方精灵），
        // 战斗中启用「敌方可能队伍」推断；初始值由 MainActivity 按下发，仅 result 态显示。
        enemyHiddenToggle = CheckBox(context).apply {
            text = context.getString(R.string.lineup_enemy_hidden)
            textSize = sText(12f)
            setTextColor(palette.secondary.toArgb())
            visibility = View.GONE
            setOnCheckedChangeListener { _, checked ->
                enemyHidden = checked
                applyEnemyHiddenDisplay(checked)
            }
        }
        enemyArea.addView(enemyHiddenToggle)
        content.addView(enemyArea)
        enemyAreaContainer = enemyArea

        // 底部可折叠调试区（2026-08-30）：双方 12 只精灵识别结果，默认折叠。
        content.addView(buildDebugContainer())
        contentScroll.addView(content)
        result.addView(contentScroll, LinearLayout.LayoutParams(
            LinearLayout.LayoutParams.MATCH_PARENT, 0, 1f
        ))
        result.addView(footerRow())
        // 标题条带挂 root 层级（result 之上）：折叠时它是唯一可见块，任何阶段都是拖拽柄
        val band = headerRow()
        titleBandView = band
        root.addView(band, LinearLayout.LayoutParams(
            LinearLayout.LayoutParams.MATCH_PARENT, LinearLayout.LayoutParams.WRAP_CONTENT
        ))

        root.addView(result, LinearLayout.LayoutParams(
            LinearLayout.LayoutParams.MATCH_PARENT, 0, 1f
        ))
        resultContainer = result

        // 编辑容器（初始隐藏）
        val edit = LinearLayout(context).apply {
            orientation = LinearLayout.VERTICAL
            visibility = View.GONE
        }
        edit.addView(editHeaderRow())
        editInput = EditText(context).apply {
            hint = context.getString(R.string.lineup_search_hint)
            textSize = sText(14f)
            setTextColor(palette.textPrimary.toArgb())
            setHintTextColor(palette.textTertiary.toArgb())
            setSingleLine(true)
            background = roundedRect(palette.backgroundSecondary.toArgb(), sdpFloat(8f), null)
            setPadding(sdp(12), sdp(8), sdp(12), sdp(8))
            addTextChangedListener(object : TextWatcher {
                override fun beforeTextChanged(s: CharSequence?, a: Int, b: Int, c: Int) {}
                override fun onTextChanged(s: CharSequence?, a: Int, b: Int, c: Int) {}
                override fun afterTextChanged(s: Editable?) {
                    refreshEditList(s?.toString() ?: "")
                }
            })
        }
        val inputLp = LinearLayout.LayoutParams(
            LinearLayout.LayoutParams.MATCH_PARENT, sdp(44)
        )
        edit.addView(editInput, inputLp)

        // 2026-08-08 滚动修复：编辑列表 weight=1 填满剩余高度（不再固定 300dp）
        val listScroll = ScrollView(context).apply {
            isVerticalScrollBarEnabled = true
        }
        editList = LinearLayout(context).apply { orientation = LinearLayout.VERTICAL }
        listScroll.addView(editList)
        val listLp = LinearLayout.LayoutParams(
            LinearLayout.LayoutParams.MATCH_PARENT, 0, 1f
        )
        listLp.topMargin = dp(8)
        edit.addView(listScroll, listLp)
        root.addView(edit, LinearLayout.LayoutParams(
            LinearLayout.LayoutParams.MATCH_PARENT, 0, 1f
        ))
        editContainer = edit

        rootView = root
    }

    private fun editHeaderRow(): LinearLayout {
        return LinearLayout(context).apply {
            orientation = LinearLayout.HORIZONTAL
            setPadding(0, 0, 0, sdp(8))

            val title = TextView(context).apply {
                text = context.getString(R.string.lineup_edit_pet)
                textSize = sText(15f)
                setTextColor(palette.textPrimary.toArgb())
                typeface = Typeface.DEFAULT_BOLD
            }
            this@LineupSelectionPanel.editTitle = title
            addView(title, LinearLayout.LayoutParams(0, sdp(28), 1f))

            val back = TextView(context).apply {
                text = context.getString(R.string.lineup_back)
                textSize = sText(13f)
                setTextColor(palette.textTertiary.toArgb())
                gravity = Gravity.CENTER
                setOnClickListener { exitEdit() }
            }
            addView(back, LinearLayout.LayoutParams(sdp(44), sdp(28)))
        }
    }

    private fun headerRow(): LinearLayout {
        return LinearLayout(context).apply {
            orientation = LinearLayout.HORIZONTAL

            val title = TextView(context).apply {
                text = "首发选择"
                textSize = sText(16f)
                setTextColor(palette.textPrimary.toArgb())
                typeface = Typeface.DEFAULT_BOLD
            }
            this@LineupSelectionPanel.headerTitle = title
            addView(title, LinearLayout.LayoutParams(0, sdp(28), 1f))

            // 折叠/展开指示箭头（▾ 展开 / ▸ 折叠），随 [toggleCollapsed] 切换
            val arrow = TextView(context).apply {
                text = "▾"
                textSize = sText(13f)
                setTextColor(palette.textTertiary.toArgb())
                gravity = Gravity.CENTER
            }
            this@LineupSelectionPanel.titleToggleArrow = arrow
            addView(arrow, LinearLayout.LayoutParams(sdp(22), sdp(28)))

            val close = TextView(context).apply {
                text = "✕"
                textSize = sText(16f)
                setTextColor(palette.textTertiary.toArgb())
                gravity = Gravity.CENTER
                setOnClickListener {
                    onCancel?.invoke()
                    hide()
                }
            }
            addView(close, LinearLayout.LayoutParams(sdp(36), sdp(28)))

            // 条带 = 拖拽柄 + 折叠开关：位移超阈值判为拖动（改 WLP x/y），否则抬起视为轻点切换。
            setOnTouchListener(bandTouchListener)
        }
    }

    private val bandTouchListener = View.OnTouchListener { _, ev ->
        val view = rootView ?: return@OnTouchListener false
        when (ev.actionMasked) {
            MotionEvent.ACTION_DOWN -> {
                lastRawX = ev.rawX
                lastRawY = ev.rawY
                bandDragging = false
                true
            }
            MotionEvent.ACTION_MOVE -> {
                val dx = ev.rawX - lastRawX
                val dy = ev.rawY - lastRawY
                if (!bandDragging && dx * dx + dy * dy > bandTapSlopPx * bandTapSlopPx) {
                    bandDragging = true
                }
                if (bandDragging) {
                    val lp = view.layoutParams as? WindowManager.LayoutParams
                        ?: return@OnTouchListener false
                    lp.x += dx.toInt()
                    lp.y += dy.toInt()
                    try {
                        windowManager.updateViewLayout(view, lp)
                    } catch (_: Exception) {
                    }
                    lastRawX = ev.rawX
                    lastRawY = ev.rawY
                }
                true
            }
            MotionEvent.ACTION_UP -> {
                val wasDrag = bandDragging
                bandDragging = false
                if (!wasDrag) toggleCollapsed()
                wasDrag
            }
            else -> false
        }
    }

    /**
     * 展开↔折叠切换（条带轻点触发，对齐白色战斗浮窗的收起体验，2026-08-27 用户反馈）。
     * 折叠：隐藏内容区、窗口缩成 200×40dp 小框；展开：恢复快照尺寸并还原当前阶段容器可见性。
     * 收起时顺带收键盘；新载荷到达时若处于折叠态保持收起（show 内部守卫）。
     */
    private fun toggleCollapsed() {
        if (!shown) return
        val view = rootView ?: return
        val lp = view.layoutParams as? WindowManager.LayoutParams ?: return
        if (!isCollapsed) {
            restoreWidthPx = if (lp.width > 0) lp.width else 0
            restoreHeightPx = if (lp.height > 0) lp.height else 0
            runCatching {
                val imm =
                    context.getSystemService(Context.INPUT_METHOD_SERVICE) as InputMethodManager
                imm.hideSoftInputFromWindow(view.windowToken, 0)
            }
            resultContainer?.visibility = View.GONE
            editContainer?.visibility = View.GONE
            // 小框收掉 root 大内边距（展开态 18/14dp 会把 40dp 高的小框内容挤没）
            view.setPadding(dp(8), dp(4), dp(8), dp(4))
            lp.width = dp(200)
            lp.height = dp(40)
            isCollapsed = true
            titleToggleArrow?.text = "▸"
        } else {
            resultContainer?.visibility = View.VISIBLE
            if (isEditing) editContainer?.visibility = View.VISIBLE
            view.setPadding(sdp(18), sdp(14), sdp(18), sdp(14))
            if (restoreWidthPx > 0) lp.width = restoreWidthPx
            if (restoreHeightPx > 0) lp.height = restoreHeightPx
            isCollapsed = false
            titleToggleArrow?.text = "▾"
        }
        try {
            windowManager.updateViewLayout(view, lp)
        } catch (_: Exception) {
        }
    }

    private fun sectionLabel(text: String): TextView {
        return TextView(context).apply {
            this.text = text
            textSize = sText(13f)
            setTextColor(palette.textTertiary.toArgb())
            setPadding(0, sdp(10), 0, sdp(6))
        }
    }

    private fun addChipRows(root: LinearLayout, side: Int) {
        // 每行 3 个 chip，共 2 行（6 只）
        for (row in 0 until 2) {
            val rowView = LinearLayout(context).apply {
                orientation = LinearLayout.HORIZONTAL
            }
            for (col in 0 until 3) {
                val index = row * 3 + col
                val chip = buildChip(side, index)
                // 48dp：容纳「种族名·形态名 + 昵称小字」两行（2026-08-27 展示升级）；
                // 窄条自适应后按 panelScale 等比缩小（sdp）。
                val lp = LinearLayout.LayoutParams(0, sdp(48), 1f)
                if (col > 0) lp.leftMargin = sdp(8)
                rowView.addView(chip, lp)
                if (side == SIDE_MY) myChips[index] = chip else enemyChips[index] = chip
            }
            val rowLp = LinearLayout.LayoutParams(
                LinearLayout.LayoutParams.MATCH_PARENT,
                LinearLayout.LayoutParams.WRAP_CONTENT
            )
            if (row > 0) rowLp.topMargin = sdp(8)
            root.addView(rowView, rowLp)
        }
    }

    /**
     * 构建单个槽位 chip：FrameLayout 容器 = 居中精灵名 + 左上角固定序号角标。
     *
     * 实际实现效果（2026-08-08 序号需求）：
     * - 布局顺序固定：每方上排 3 个（左→右 1-3），下排 3 个（左→右 4-6），
     *   序号角标常驻左上角，不随首发标记/精灵名变化。
     * - 精灵名 TextView 带 tag "chip_name"，供 [refreshChip] 更新文本与首发标记。
     */
    private fun buildChip(side: Int, index: Int): FrameLayout {
        val name = TextView(context).apply {
            tag = "chip_name"
            text = if (side == SIDE_MY) myNames[index] else enemyNames[index]
            textSize = sText(11f)
            setTextColor(palette.textPrimary.toArgb())
            maxLines = 2
            ellipsize = TextUtils.TruncateAt.END
            gravity = Gravity.CENTER
        }
        // 左上角固定序号角标（index 0-5 → 显示 1-6）
        val badge = TextView(context).apply {
            text = (index + 1).toString()
            textSize = sText(9f)
            setTextColor(palette.secondary.toArgb())
            gravity = Gravity.CENTER
            background = roundedRect(palette.backgroundSecondary.copy(alpha = 0.4f).toArgb(), sdpFloat(4f), null)
            setPadding(sdp(3), sdp(1), sdp(3), sdp(1))
        }
        // 右上角低置信角标（ADR-013 S1-2）：默认隐藏，refreshChip 按置信度切换。
        // 引导用户点按该槽确认/纠正——确认即产出纠正样本回流训练（众包飞轮助推器）。
        val lowConfBadge = TextView(context).apply {
            tag = "chip_lowconf"
            text = context.getString(R.string.lineup_low_confidence)
            textSize = sText(8f)
            setTextColor(Tokens.Overlay.WarningInk.toArgb())
            gravity = Gravity.CENTER
            background = roundedRect(Tokens.Overlay.Warning.toArgb(), sdpFloat(4f), null)
            setPadding(sdp(3), sdp(1), sdp(3), sdp(1))
            visibility = android.view.View.GONE
        }
        return FrameLayout(context).apply {
            addView(
                name,
                FrameLayout.LayoutParams(
                    FrameLayout.LayoutParams.MATCH_PARENT,
                    FrameLayout.LayoutParams.MATCH_PARENT
                )
            )
            val badgeLp = FrameLayout.LayoutParams(
                FrameLayout.LayoutParams.WRAP_CONTENT,
                FrameLayout.LayoutParams.WRAP_CONTENT,
                Gravity.TOP or Gravity.START
            )
            badgeLp.leftMargin = sdp(2)
            badgeLp.topMargin = sdp(2)
            addView(badge, badgeLp)
            val lowLp = FrameLayout.LayoutParams(
                FrameLayout.LayoutParams.WRAP_CONTENT,
                FrameLayout.LayoutParams.WRAP_CONTENT,
                Gravity.TOP or Gravity.END
            )
            lowLp.rightMargin = sdp(2)
            lowLp.topMargin = sdp(2)
            addView(lowConfBadge, lowLp)
            isClickable = true
            setOnClickListener {
                // 识别中/识别失败：槽位为占位（「识别中…」/「—」），不可编辑——
                // 2026-08-09 修复：识别中点击进入编辑态后，识别完成 showResult
                // 未复位 isEditing → 后续所有槽位点击被 !isEditing 挡住 → 槽位
                // 永久不可点击（用户实测：只能点取消/阵容分析/敌方不可见开关）。
                if (stage == STAGE_LOADING || stage == STAGE_ERROR) return@setOnClickListener
                // lead 态（首发分析）纯参考呈现：chip 点击无操作（ADR-032，
                // 实际首发以进战斗后场上头像识别为准，不再有标记首发交互）。
                if (stage == STAGE_LEAD) return@setOnClickListener
                // result 态：点击直接进入编辑（长按已移除，仅点击）
                if (!isEditing) {
                    enterEdit(side, index)
                }
            }
            // 长按 = 快速标随机（v1.1，2026-09-08）：大师以下/敌方隐藏场景敌方 6 槽常全空，
            // 逐槽「点槽位→搜索→返回」过繁；长按直达「标为随机」。已标随机时无动作
            // （选具体精灵需进编辑弹窗，会自动清随机）。
            isLongClickable = true
            setOnLongClickListener {
                if (stage != STAGE_RESULT || isEditing) return@setOnLongClickListener true
                val dataArr = if (side == SIDE_MY) myData else enemyData
                if (!dataArr[index].optBoolean("isRandom", false)) {
                    applyRandomSelection(side, index)
                    android.util.Log.i(
                        "LineupSelectionPanel",
                        "长按标记随机槽: side=$side slot=$index",
                    )
                }
                true
            }
            background = chipBackground()
        }
    }

    private fun footerRow(): LinearLayout {
        return LinearLayout(context).apply {
            orientation = LinearLayout.HORIZONTAL
            setPadding(0, sdp(14), 0, 0)

            // 左按钮：随阶段切换为「取消」/「返回编辑」（文案与行为由 updateFooter 管理）
            val left = TextView(context).apply {
                text = context.getString(R.string.lineup_cancel)
                textSize = sText(14f)
                gravity = Gravity.CENTER
                setTextColor(palette.secondary.toArgb())
                background = roundedRect(palette.backgroundSecondary.toArgb(), sdpFloat(8f), null)
            }
            footerLeft = left
            addView(left, LinearLayout.LayoutParams(0, sdp(40), 1f))

            // 右按钮：随阶段切换为「确认」/「好的」/「关闭」
            val right = TextView(context).apply {
                text = context.getString(R.string.lineup_confirm)
                textSize = sText(14f)
                typeface = Typeface.DEFAULT_BOLD
                gravity = Gravity.CENTER
                setTextColor(Color.WHITE)
                background = roundedRect(palette.primary.toArgb(), sdpFloat(8f), null)
            }
            footerRight = right
            val lp = LinearLayout.LayoutParams(0, sdp(40), 1f)
            lp.leftMargin = sdp(12)
            addView(right, lp)

            // 初始按当前阶段绑定（buildView 时 stage=STAGE_LOADING → 取消 + 禁用进入首发选择）
            updateFooter()
        }
    }

    // ── 编辑交互 ────────────────────────────────────────────

    private var isEditing = false

    private fun enterEdit(side: Int, index: Int) {
        isEditing = true
        cancelAutoAdvance()  // 用户正在改阵容：不抢面板（改完不重启计时，避免半途被顶走）
        editingSide = side
        editingIndex = index
        val sideName = if (side == SIDE_MY) "我方" else "对方"
        editTitle?.text = context.getString(R.string.lineup_edit_pet_title, sideName, index + 1)
        editContainer?.visibility = View.VISIBLE
        resultContainer?.visibility = View.GONE
        editInput?.setText("")
        refreshEditList("")
        setFocusable(true)
        editInput?.requestFocus()
    }

    private fun exitEdit() {
        isEditing = false
        editContainer?.visibility = View.GONE
        resultContainer?.visibility = View.VISIBLE
        refreshAllChips()
        setFocusable(false)
        // 收起键盘
        val imm = context.getSystemService(Context.INPUT_METHOD_SERVICE) as InputMethodManager
        imm.hideSoftInputFromWindow(rootView?.windowToken, 0)
    }

    /**
     * 槽位置为随机占位（v1.1，2026-09-08）：name/form 清空 + isRandom=true。
     *
     * 语义（D4）：随机槽 = 无确定精灵的占位，不参与首发分析/引擎名单（name 空 → 上层
     * 空名跳过）；进入对局后游戏生成的确定精灵另行识别/修正为具体精灵（届时自动清随机）。
     */
    private fun applyRandomSelection(side: Int, index: Int) {
        val dataArr = if (side == SIDE_MY) myData else enemyData
        val nameArr = if (side == SIDE_MY) myNames else enemyNames
        val nickArr = if (side == SIDE_MY) myNicknames else enemyNicknames
        dataArr[index] = JSONObject()
            .put("name", "")
            .put("form", "")
            .put("isRandom", true)
            // edited=true：用户显式标定该槽为随机（或撤销具体精灵），供宿主按槽合并判定；
            // 随机槽在引擎侧以占位保位（is_placeholder），不入具体精灵名单。
            .put("edited", true)
        nameArr[index] = "随机"
        nickArr[index] = null
        refreshAllChips()
    }

    /** 编辑列表「随机精灵」快捷行（refreshEditList 空关键字时置顶展示）。 */
    private fun addEditRandomRow(list: LinearLayout) {
        val row = TextView(context).apply {
            text = context.getString(R.string.lineup_random_pet)
            textSize = sText(13f)
            setTextColor(palette.primary.toArgb())
            setPadding(sdp(8), sdp(8), sdp(8), sdp(8))
            isClickable = true
            setOnClickListener {
                applyRandomSelection(editingSide, editingIndex)
                exitEdit()
            }
            background = roundedRect(palette.backgroundSecondary.toArgb(), dpFloat(6), null)
        }
        val lp = LinearLayout.LayoutParams(
            LinearLayout.LayoutParams.MATCH_PARENT,
            LinearLayout.LayoutParams.WRAP_CONTENT
        )
        lp.bottomMargin = dp(4)
        list.addView(row, lp)
    }

    /** 按关键字过滤精灵列表（本地，不依赖网络）。 */
    private fun refreshEditList(keyword: String) {
        val list = editList ?: return
        list.removeAllViews()
        val kw = keyword.trim()
        // 随机精灵快捷项（v1.1）：空关键字时置顶展示——大师以下/敌方隐藏场景敌方 6 槽
        // 常全空，随机占位是高频标注；搜索具体精灵时隐藏避免干扰。
        if (kw.isEmpty()) addEditRandomRow(list)
        // 统一搜索核心（ADR-121）：字段=「名称（形态）」展示串，口径与全应用一致（空查询返回原列表引用）。
        // 原实现为区分大小写的 contains；改用核心后统一为不区分大小写 + 归一化 + 拼音（有意纠正的口径分叉）。
        val filtered = SearchCore.filter(petList, kw) { listOf(it) }.take(50)
        if (filtered.isEmpty()) {
            val empty = TextView(context).apply {
                // 名录为空 ≠ 搜索无结果：明确区分（名录未注入曾是「输全名也搜不到」的真根因，
                // 旧文案「未找到，请输入完整名称」把加载问题误导成用户输入问题）。
                text = if (petList.isEmpty()) {
                    context.getString(R.string.lineup_catalog_not_ready)
                } else {
                    context.getString(R.string.lineup_not_found)
                }
                textSize = sText(12f)
                setTextColor(palette.secondary.toArgb())
                setPadding(0, sdp(10), 0, sdp(10))
            }
            list.addView(empty)
            return
        }
        for (name in filtered) {
            val item = TextView(context).apply {
                text = name
                textSize = sText(13f)
                setTextColor(palette.textPrimary.toArgb())
                setPadding(sdp(8), sdp(8), sdp(8), sdp(8))
                isClickable = true
                setOnClickListener {
                    // 选中：更新对应槽位。
                    // 2026-08-08 形态展开：petList 条目为「名称（形态）」格式
                    //（如"乌拉塔（极夜的样子）"），拆回 name + form 存入。
                    // 无括号的纯名称 → form 为空（默认形态）。
                    val (petName, petForm) = splitPetForm(name)
                    // 用户手工指定具体精灵（2026-09-10 r8.5）：
                    // - edited=true：显式标记「用户已编辑」，供宿主按槽合并时覆盖底座值；
                    // - 原队伍库配装（性格/个体/技能/血脉）整体清空——新精灵的配装由宿主
                    //   按「广场配置」另行带入，广场无该精灵配置则用引擎默认（无配置）。
                    //   ivs/skills 以空数组表达「无配置」（区别于 6 项实值）。
                    val target = JSONObject()
                        .put("name", petName)
                        .put("form", petForm)
                        .put("isRandom", false)
                        .put("formId", "")
                        .put("nature", "")
                        .put("ivs", JSONArray())
                        .put("skills", JSONArray())
                        .put("bloodlineType", "")
                        .put("bloodlineElement", "")
                        .put("edited", true)
                    if (editingSide == SIDE_MY) myData[editingIndex] = target
                    else enemyData[editingIndex] = target
                    // 手动改选形态：原 OCR 昵称作废（新槽位语义由用户重新认定）
                    if (editingSide == SIDE_MY) myNicknames[editingIndex] = null
                    else enemyNicknames[editingIndex] = null
                    if (editingSide == SIDE_MY) {
                        myNames[editingIndex] = if (petForm.isEmpty()) petName else "$petName·$petForm"
                    } else {
                        enemyNames[editingIndex] = if (petForm.isEmpty()) petName else "$petName·$petForm"
                    }
                    exitEdit()
                }
                background = roundedRect(palette.backgroundSecondary.toArgb(), dpFloat(6), null)
            }
            val lp = LinearLayout.LayoutParams(
                LinearLayout.LayoutParams.MATCH_PARENT,
                LinearLayout.LayoutParams.WRAP_CONTENT
            )
            lp.bottomMargin = dp(4)
            list.addView(item, lp)
        }
    }

    // ── 确认载荷 ────────────────────────────────────────────

    /**
     * 构建阵容确认载荷（onAnalyzeLineup 携带）。
     *
     * 每侧 6 槽对象字段（[myData] / [enemyData] 原样序列化）：
     * - `name`/`form`/`isRandom`：槽位精灵与随机占位标记；
     * - `edited`（2026-09-10 r8.5）：**用户是否在面板手工编辑过该槽**——true = 用户显式
     *   改选精灵或标记随机（应覆盖底座队伍值）；false = 来自识别结果或候选队伍库底座。
     *   供宿主按槽合并引擎入参（面板选中队伍为底座 + 已编辑槽覆盖）时判定，避免
     *   「本地阵容含随机槽时整队被当完全真值、面板修正被短路丢弃」。
     * - 我方具体槽另带 `formId`/`nature`/`ivs`/`skills`/`bloodlineType`/`bloodlineElement`
     *   （候选队伍库配装；手工编辑的槽为无配置空值）。
     *
     * `myTeamSelected`（2026-09-11 r8.6）：true = 面板已选中候选队伍，`myLineup` 各槽已由
     * 该队伍槽级配装物化（TeamMatcher.resolveSlots 产物）→ 宿主以此为我方引擎入参底座；
     * false = 面板无候选队伍，宿主回退「已保存出战队伍 / 识别结果」。
     *
     * `myLeadSlot`/`enemyLeadSlot` 字段保留仅为向后兼容（ADR-032：值恒 0，
     * 不再被消费——实际首发以进战斗后场上头像识别为准）。
     */
    private fun buildConfirmPayload(): String {
        val myArr = JSONArray()
        val enemyArr = JSONArray()
        for (i in 0 until 6) {
            myArr.put(myData[i])
            enemyArr.put(enemyData[i])
        }
        return JSONObject()
            .put("myLeadSlot", 0)
            .put("enemyLeadSlot", 0)
            .put("myLineup", myArr)
            .put("enemyLineup", enemyArr)
            // 阶段六 v1.3：大师以下段位判定手动标注（勾选=敌方阵容不可见）
            .put("enemyHidden", enemyHidden)
            // r8.6：面板是否选中候选队伍（决定宿主我方引擎入参底座来源）
            .put("myTeamSelected", selectedTeamMatchIndex >= 0)
            .toString()
    }

    // ── 样式刷新 ────────────────────────────────────────────

    private fun refreshAllChips() {
        for (i in 0 until 6) {
            refreshChip(myChips[i], myNames[i], myNicknames[i], isLowConfidence(myData[i], myConfidences[i]))
            refreshChip(enemyChips[i], enemyNames[i], enemyNicknames[i], isLowConfidence(enemyData[i], enemyConfidences[i]))
        }
    }

    /** 低置信判定（ADR-013 S1-2）：有确定精灵（非空/非随机）且槽位置信度低于阈值。 */
    private fun isLowConfidence(data: JSONObject, confidence: Double?): Boolean =
        confidence != null && confidence < LOW_CONFIDENCE_THRESHOLD &&
            data.optString("name").isNotEmpty() && !data.optBoolean("isRandom", false)

    private fun refreshChip(
        chip: FrameLayout?,
        text: String,
        subtitle: String? = null,
        lowConfidence: Boolean = false,
    ) {
        chip ?: return
        // 精灵名 TextView（tag="chip_name"）更新文本；序号角标不随刷新变化。
        // subtitle = 玩家自定义名：换行小字展示在名称下方（2026-08-27 需求）。
        val name = chip.findViewWithTag<TextView>("chip_name")
        name.text = if (subtitle.isNullOrBlank()) {
            text
        } else {
            SpannableStringBuilder(text).apply {
                append("\n")
                val start = length
                append(subtitle)
                setSpan(AbsoluteSizeSpan(9, true), start, length, Spanned.SPAN_EXCLUSIVE_EXCLUSIVE)
                setSpan(
                    ForegroundColorSpan(palette.secondary.toArgb()),
                    start, length, Spanned.SPAN_EXCLUSIVE_EXCLUSIVE,
                )
            }
        }
        // 低置信角标（ADR-013 S1-2）：loading/error 刷新路径默认参数 false → 恒隐藏。
        chip.findViewWithTag<TextView>("chip_lowconf")?.visibility =
            if (lowConfidence) android.view.View.VISIBLE else android.view.View.GONE
        chip.background = chipBackground()
    }

    private fun chipBackground(): GradientDrawable {
        return roundedRect(palette.backgroundSecondary.toArgb(), dpFloat(8), null)
    }

    /** 切换窗口可聚焦状态（编辑输入需要去掉 FLAG_NOT_FOCUSABLE）。 */
    private fun setFocusable(focusable: Boolean) {
        val view = rootView ?: return
        if (!shown) return
        try {
            val params = view.layoutParams as WindowManager.LayoutParams
            if (focusable) {
                params.flags = params.flags and WindowManager.LayoutParams.FLAG_NOT_FOCUSABLE.inv()
                params.softInputMode = WindowManager.LayoutParams.SOFT_INPUT_ADJUST_RESIZE
            } else {
                params.flags = params.flags or WindowManager.LayoutParams.FLAG_NOT_FOCUSABLE
            }
            windowManager.updateViewLayout(view, params)
        } catch (_: Exception) {
            // 忽略
        }
    }

    // ── 工具 ────────────────────────────────────────────────

    private fun roundedRect(fill: Int, radius: Float, stroke: Int?): GradientDrawable {
        return GradientDrawable().apply {
            shape = GradientDrawable.RECTANGLE
            setColor(fill)
            cornerRadius = radius
            if (stroke != null) {
                setStroke(dp(1), stroke)
            }
        }
    }

    private fun dp(v: Int): Int = (v * context.resources.displayMetrics.density).toInt()

    private fun dpFloat(v: Int): Float = v * context.resources.displayMetrics.density

    // ── 窄条自适应缩放系数（2026-08-30） ─────────────────────────────
    // 新面板宽 / 原面板基准宽 = 0.55 / 0.72 ≈ 0.764。窗口收窄后，内部所有
    // 元素（标题/网格/按钮/字号/间距/圆角）按该比例等比缩小，实现「内容大小
    // 一并调整」，且不因窗口变窄而溢出或挤压。
    private val panelScale: Float get() = PANEL_WIDTH_RATIO / PANEL_SOURCE_WIDTH_RATIO

    /** 缩放后的 dp 值：sdp(v) = v * panelScale * density。 */
    private fun sdp(v: Int): Int = (v * panelScale * context.resources.displayMetrics.density).toInt()

    /** 缩放后的 dpFloat 值（圆角半径等浮点尺寸）。 */
    private fun sdpFloat(v: Float): Float = v * panelScale * context.resources.displayMetrics.density

    /** 缩放后的字号（sp）：sText(v) = v * panelScale。 */
    private fun sText(v: Float): Float = v * panelScale

    /** 真实屏幕尺寸（跟随当前显示方向），面板尺寸适配用。 */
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

    /**
     * 拆分「名称（形态）」为 (name, form)。
     *
     * 2026-08-08 形态展开支持：Flutter 侧 petList 现在包含全部非首领形态
     * 条目（如"乌拉塔（极夜的样子）"）。此处用中文全角括号拆分；
     * 无括号的纯名称返回 (名称, 空串)（默认形态）。
     */
    private fun splitPetForm(display: String): Pair<String, String> {
        val open = display.indexOf('（')
        val close = display.lastIndexOf('）')
        if (open > 0 && close > open) {
            return Pair(display.substring(0, open).trim(), display.substring(open + 1, close).trim())
        }
        return Pair(display.trim(), "")
    }
}
