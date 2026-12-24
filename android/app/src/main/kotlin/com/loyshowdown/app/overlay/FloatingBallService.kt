package com.loyshowdown.app.overlay

import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.app.Service
import android.app.usage.UsageEvents
import android.app.usage.UsageStatsManager
import android.content.Context
import android.content.Intent
import android.graphics.Bitmap
import android.graphics.BitmapFactory
import android.graphics.Canvas
import android.graphics.ColorMatrix
import android.graphics.ColorMatrixColorFilter
import android.os.Bundle
import android.graphics.Paint
import android.graphics.PixelFormat
import android.graphics.RectF
import android.graphics.drawable.GradientDrawable
import android.os.Binder
import android.os.Build
import android.os.IBinder
import android.view.Gravity
import android.view.MotionEvent
import android.view.View
import android.view.WindowManager
import android.widget.FrameLayout
import android.widget.LinearLayout
import android.widget.TextView
import androidx.core.app.NotificationCompat
import com.loyshowdown.app.MainActivity
import com.loyshowdown.app.R
import com.loyshowdown.app.capture.ProtocolCaptureHints
import com.loyshowdown.app.capture.ProtocolCaptureProbe
import com.loyshowdown.app.capture.ProtocolSessionPhase
import com.loyshowdown.app.capture.ProtocolSessionState
import com.loyshowdown.app.di.FloatingBallEntryPoint
import com.loyshowdown.app.service.OfflineAnalyzer
import com.loyshowdown.core.data.analytics.TrackEvents
import com.loyshowdown.core.data.repository.EventTrackRepository
import com.loyshowdown.feature.battleui.contract.DebugOverlayData
import dagger.hilt.android.EntryPointAccessors
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.cancel
import kotlinx.coroutines.flow.distinctUntilChanged
import kotlinx.coroutines.flow.map
import kotlinx.coroutines.launch
import androidx.compose.ui.graphics.toArgb
import com.loyshowdown.core.ui.theme.Tokens
import com.loyshowdown.core.ui.util.UsageAccess

/**
 * 悬浮战斗助手前台服务。
 *
 * 实际实现效果：
 * - 以 ForegroundService 运行，保持进程不被系统回收
 * - 在屏幕上显示一个可拖拽的悬浮球（游戏图标小圆球）
 * - 点击悬浮球触发屏幕截取（通过 ScreenCaptureManager）
 * - 截图完成后保存为 PNG 缓存文件，通过回调通知 Flutter
 *
 * 生命周期：
 * - Flutter 调用 startService() → onCreate → onStartCommand → 显示悬浮球
 * - Flutter 调用 stopService() → onDestroy → 移除悬浮球 + 释放截屏资源
 * - 用户点击悬浮球 → captureScreen() → 截图 → onScreenshotCaptured 回调
 */
class FloatingBallService : Service() {

    companion object {
        const val CHANNEL_ID = "floating_battle_channel"
        const val NOTIFICATION_ID = 10001

        /**
         * 通知动作：关闭助手（ADR-265 D6）。
         *
         * 走 `PendingIntent.getService` 直达本服务（不经 Activity）——球被遮挡/拖出屏时，
         * 通知栏是唯一仍可达的入口，必须能一步停，而不是「打开 App → 找设置 → 关」。
         */
        const val ACTION_STOP_ASSISTANT = "com.loyshowdown.app.action.STOP_ASSISTANT"

        /** 通知正文（待机态；其余阶段由 [phaseNotificationText] 派生，禁止各处另写字面量）。 */
        private const val NOTIFICATION_TEXT_IDLE = "待机 · 点球开局（或等自动开局）"

        /**
         * 自动开局补足间隔（同 [com.loyshowdown.app.MainActivity] 旧实现口径）：`STARTER`
         * 出现后至少等这么久再自动入场，避免 `0x3bc` 成簇出现时抢在名单成型前弹面板。
         */
        private const val AUTO_ENTER_MIN_INTERVAL_MS = 1_000L

        /** 分析完成/失败提示用的独立通知渠道（IMPORTANCE_DEFAULT，可发声提醒）。 */
        const val CHANNEL_ID_ANALYSIS = "offline_analysis_channel"

        /** 分析完成通知 ID（独立于常驻通知，用户可滑掉）。 */
        const val NOTIFICATION_ID_ANALYSIS = 10002

        /**
         * 当前运行中的服务实例（同进程；[onCreate] 置入 / [onDestroy] 清除）。
         *
         * 用途：`harvest` 构建的开发者接收器需要「不发 Intent、直接调方法」——悬浮 UI 的
         * 隐藏/恢复不能依赖 start/stopService（服务被 app 进程绑定，stopService 只清 started
         * 状态、不销毁，实测窗口不消失）。
         */
        @Volatile
        var instance: FloatingBallService? = null
            private set

        /** 悬浮球尺寸（dp） */
        private const val BALL_SIZE_DP = 48

        /** 拖拽判定阈值（px）：移动距离小于此值视为点击 */
        private const val CLICK_THRESHOLD_PX = 10

        /** 球心图标边长占球直径的比例（2026-09-17 · 球心由「B」文字改为应用图标）。
         * 与 Windows 端 `BALL_ICON_SIZE = 32` / 48px 球径同口径，保证两端图标占比一致。
         * 注：源图字形仅占画布 ~86%×92%（四周留白），故实际字形约占球径 58%×63%。 */
        private const val BALL_ICON_RATIO = 0.68f

        /** 长按悬浮球弹出「录制/分析」菜单的判定时长（ms，2026-08-29）。
         * 2026-08-30 由 600 上调 900，再收敛至 500（用户反馈）：此前调阈值不解决误弹，
         * 根因实为 postDelayed/removeCallbacks 的 Handler 实例不匹配（见 member 注释），
         * 修复后阈值本身可收紧。现按住 ≥ 500ms 弹「录制/分析」菜单，
         * 快速点击（按下到抬起 < 500ms）稳定走 onBallClick 截图识别。 */
        private const val BALL_LONG_PRESS_MS = 500L

        /** 语音理由最短有效时长：低于此值丢弃（MediaRecorder.stop 对极短录音会抛异常）。 */
        private const val NOTE_MIN_DURATION_MS = 500L

        /** 语音理由采集日志标签（独立便于 `adb logcat -s NoteCapture` 过滤）。 */
        private const val NOTE_TAG = "NoteCapture"

        /** 空闲冻结阈值（悬浮窗隐藏且无对局 2min，阶段 5 评审 5）。 */
        private const val IDLE_FREEZE_DELAY_MS = 120_000L

        /** 前台应用轮询间隔（ADR-13，2026-08-09）。 */
        private const val POLL_INTERVAL_MS = 2000L

        /**
         * 无障碍截屏回调等待上限（2026-08-27 修复「识别中」永久卡死）。
         * HyperOS 存在 takeScreenshot 受理后 onSuccess/onFailure 均不触发的静默丢帧，
         * 无兜底时 UI 将无限停留在「识别中」浮窗（真机实测：第一回合结束仍未复位）。
         */
        private const val A11Y_CAPTURE_TIMEOUT_MS = 4000L

        /** 前台事件流判定窗口（毫秒）：任何应用切换都会产生事件，窗口内无事件即沿用上次判定。 */
        private const val EVENT_WINDOW_MS = 30_000L

        /**
         * 首发建议占屏上限（ADR-255 D7）：建议保留到双方场上精灵呈现，最多 30s
         * （桌面 `OverlayRoot.tsx:2153` 同值；改阈值须两端同步）。
         */
        private const val LEAD_PANEL_HOLD_MS = 30_000L

        /**
         * 哨兵静默兜底上限（实时性 v2）：超过该时长没有任何完整识别转发时，
         * 强制触发一轮识别（画面完全静止的决策等待期自愈，防漏拍）。
         */
        private const val MAX_AUTO_SILENCE_MS = 10_000L

        // ── 战斗预选数据 Intent extras 键名（2026-08-26 · 悬浮对战链路串联） ──
        // 键名契约收敛于 FloatingBallController（battle-ui 契约层，ADR-007），
        // 此处转发契约常量，禁止重复定义字符串（防键名分叉）。
        /** 我方队伍 ID（String）。 */
        const val EXTRA_TEAM_ID = com.loyshowdown.feature.battleui.contract.FloatingBallController.EXTRA_TEAM_ID
        /** 我方首发精灵在队伍中的索引（Int，0-based）。 */
        const val EXTRA_MY_STARTER_INDEX = com.loyshowdown.feature.battleui.contract.FloatingBallController.EXTRA_MY_STARTER_INDEX
        /** 敌方首发精灵在敌方阵容中的索引（Int，0-based）。 */
        const val EXTRA_ENEMY_STARTER_INDEX = com.loyshowdown.feature.battleui.contract.FloatingBallController.EXTRA_ENEMY_STARTER_INDEX
        /** 敌方阵容 JSON 数组字符串（[{name,form}]，最多 6 个）。 */
        const val EXTRA_ENEMY_PETS_JSON = com.loyshowdown.feature.battleui.contract.FloatingBallController.EXTRA_ENEMY_PETS_JSON
    }

    private val binder = LocalBinder()
    private lateinit var windowManager: WindowManager
    private lateinit var screenCaptureManager: ScreenCaptureManager
    private var floatingBallView: View? = null

    /** 圆底画笔（复用：onDraw 每帧调用，不可在帧内 new Paint，L1-009）。 */
    private val ballCirclePaint = Paint(Paint.ANTI_ALIAS_FLAG)

    /** 图标画笔（复用；两态差异只切 [ballIconPaint] 的 `colorFilter`）。 */
    private val ballIconPaint = Paint(Paint.ANTI_ALIAS_FLAG or Paint.FILTER_BITMAP_FLAG)

    /** 图标绘制目标矩形（复用，避免 onDraw 每帧分配 RectF）。 */
    private val ballIconDst = RectF()

    /** 球心图标位图缓存（按球径 × [BALL_ICON_RATIO] 缩放一次，见 [ensureBallIcon]）。 */
    private var ballIconBitmap: Bitmap? = null

    /**
     * 球心图标「单色剪影」滤镜（2026-09-17 · 球心由「B」文字改为应用图标）。
     *
     * 源图 [R.mipmap.ic_launcher_transparent] 主体是单一蓝 `#2256E7`，而球底也是蓝色
     * （运行态 `0xCC4A90D9`）——原色直绘会与圆底糊成一片。故运行时用 [ColorMatrix] 把
     * RGB 强制为目标灰阶、仅保留源图 alpha（即字形轮廓），得到纯色剪影（**不新增灰色
     * 图片资源**，两态均运行时派生）：
     * - 运行态 = 白剪影（等价于原白色「B」文字；对齐 Windows `brightness(0) invert(1)`）；
     * - 锁定态 = 浅灰剪影 `#B8B8B8`（对齐 Windows `brightness(0) invert(0.72)`）。未用
     *   `grayscale`：源图单色蓝灰度化后落在 `#646464` 深灰，压在锁定态半透明灰底
     *   `0x668C8C8C` 上遇深色桌面会与底色同亮度而消失。
     *
     * 约定：矩阵**不改 alpha**（第 4 行恒为 `1,0`），避让 Android 预乘 alpha 的语义歧义；
     * 字形抗锯齿由源图 alpha 原样保留。
     */
    private val ballIconFilterOn = ColorMatrixColorFilter(
        ColorMatrix(
            floatArrayOf(
                0f, 0f, 0f, 0f, 255f,
                0f, 0f, 0f, 0f, 255f,
                0f, 0f, 0f, 0f, 255f,
                0f, 0f, 0f, 1f, 0f
            )
        )
    )

    /** 锁定态滤镜：同上但 RGB 落到 `#B8B8B8`（浅灰剪影）。 */
    private val ballIconFilterOff = ColorMatrixColorFilter(
        ColorMatrix(
            floatArrayOf(
                0f, 0f, 0f, 0f, 184f,
                0f, 0f, 0f, 0f, 184f,
                0f, 0f, 0f, 0f, 184f,
                0f, 0f, 0f, 1f, 0f
            )
        )
    )

    /**
     * 悬浮球锁定态（2026-08-28 · 目标应用门控）。
     * true = 置灰半透明，点击提示「请在游戏中使用该功能」，不触发识别。
     * 语义（2026-09-03 修正）：未授权「使用情况访问」永不置灰；已授权时仅当
     * 前台判定可确定且非目标应用才置灰（无法判定前台放行，见 [isBallLocked]）。
     */
    private var ballLocked = false

    /** 短暂提示浮窗（确认后反馈，2026-08-09）：用户在游戏界面时，应用内
     * 跳转不可见，用此浮窗提示「已进入对局记录」等；显示 ~6s 后自动消失。
     */
    private var briefNoteView: TextView? = null

    /** BriefNote 防抖记录（同文案去重窗口）。 */
    private var lastBriefText: String? = null
    private var lastBriefAtMs = 0L

    /** 对局中手动识别的上一帧 dHash（画面未变化则跳过重复识别，对齐旧版帧差去重）。 */
    private var lastManualBattleFrameHash: Long? = null

    /** 对局进行中提示（MainActivity 按会话状态同步）：对局中点球只弹 BriefNote，不弹首发大板。 */
    @Volatile
    var inBattleHint: Boolean = false
    private var briefNoteHideRunnable: Runnable? = null

    /** BriefNote 隐藏调度专用 Handler（单一实例，2026-08-30 修复同类 postDelayed/removeCallbacks 实例不匹配问题）。 */
    private val briefNoteHideHandler = android.os.Handler(android.os.Looper.getMainLooper())

    /** ADR-181 P1：点球时暂存的协议名单（等干净帧抓取后再出面板，避免面板遮挡首发识别区）。 */
    private var pendingProtocolLineup: ProtocolCaptureProbe.State? = null

    /** 协议首发面板兜底定时器（抓帧失败时也要出面板，不许「点了没反应」）。 */
    private val protocolPanelFallback = android.os.Handler(android.os.Looper.getMainLooper())

    /** 截图回调（直传 Bitmap，免 PNG 落盘/重解码往返，2026-08-27 性能优化）— 由 MainActivity 设置 */
    var onScreenshotCaptured: ((Bitmap) -> Unit)? = null

    /** 自动记录截图回调（自动轮询/全自动模式触发，直传 Bitmap）— 由 MainActivity 设置。
     *  第二参数 contentChanged（实时性 v2）：哨兵判定画面有变化（含静默兜底强制）为 true；
     *  识别级据此走「场景内刷新」路径（同对局场景 + 画面变化 → 精细识别捕获横幅/HP）。 */
    var onAutoScreenshotCaptured: ((Bitmap, Boolean) -> Unit)? = null

    /** 状态变更回调 — 由 MainActivity 设置 */
    var onStatusChanged: ((String) -> Unit)? = null

    /** 需要 MediaProjection 授权时的回调 — 由 MainActivity 设置 */
    var onNeedsProjectionAuth: (() -> Unit)? = null

    /** 阵容分析回调（参数为编辑后的完整 12 槽数据 JSON）— 由 MainActivity 设置 */
    var onAnalyzeLineup: ((String) -> Unit)? = null

    /** 首发浮窗取消回调 — 由 MainActivity 设置 */
    var onLineupCanceled: (() -> Unit)? = null

    // ── 战斗预选数据（2026-08-26 · 悬浮对战链路串联） ──
    /**
     * 从「开始对局」按钮携带的战斗预选数据（队伍 ID、双方首发索引、敌方阵容 JSON）。
     * 由 [onStartCommand] 读取 Intent extras 写入，识别完成后用于增强 LineupSelectionPanel 载荷。
     * 读取后由 [consumePendingBattleContext] 取出并清除（一次性消费）。
     */
    var pendingBattleContext: Bundle? = null
        private set

    /** 截屏初始化失败回调（授权后 createVirtualDisplay 失败等）— 由 MainActivity 设置 */
    var onProjectionInitError: (() -> Unit)? = null

    /** 用户在战斗浮窗执行操作（技能选择/换人/AI确认）的回调 — 由 MainActivity 设置 */
    var onBattleAction: ((String) -> Unit)? = null

    /**
     * 推断页模型需要重建（ADR-206 D2 · B3）。
     *
     * 装配层在 MainActivity（持有 [FloatingBattleEngineManager]）；服务只做转发，
     * 避免服务再持有一份引擎管理器（L1-016 单一持有）。
     */
    var onInferenceDirty: ((OverlayState) -> Unit)? = null

    /** 推断页三场景请求（技能键 + 当前快照；结果经 [renderSkillVariants] 回灌）。 */
    var onSkillVariantsRequested: ((InferenceRequestSlot, String, OverlayState) -> Unit)? = null

    /** 本次授权是否由「点击悬浮球」触发（用于授权后是否自动退回游戏界面） */
    var projectionRequestedFromBall = false

    /** 首发选择悬浮面板（系统级 Overlay，显示在游戏画面之上） */
    private var lineupPanel: LineupSelectionPanel? = null

    /**
     * 「识别中」loading 浮窗是否正在展示（2026-08-27 终态兜底用）。
     * 区别于结果面板：只有 loading 态才允许「识别完成但非首发选择场景」时撤回，
     * 防止兜底逻辑把已展示的结果面板误隐藏。
     */
    private var lineupLoadingShown = false

    // ── 悬浮窗窗口（ComposeView 渲染，2026-08-23 架构一致性重做）────────

    /** 悬浮窗窗口（TYPE_APPLICATION_OVERLAY + ComposeView）。 */
    private var battleOverlayWindow: BattleOverlayWindow? = null

    /** 面板形态订阅（P1.4）；onDestroy 取消。 */
    private var panelFormJob: kotlinx.coroutines.Job? = null

    /**
     * 非游戏前台时是否抑制浮窗显示（2026-08-29 用户要求：切出游戏 app 时隐藏浮窗，
     * 但不中断浮窗战斗记录）。true = 仅缓存状态、不创建/显示窗口；回到游戏前台时复位。
     * 记录管线（识别/引擎）独立于窗口，不受影响。
     */
    private var overlaySuppressed = false

    /** 最近一次浮窗状态快照（窗口被抑制/隐藏期间缓存，回到前台时用于恢复渲染）。 */
    private var lastOverlayState: OverlayState? = null

    /**
     * C 形态 HUD 控制器（契约 `docs/契约_悬浮助手C_HUD_v1.md`）。
     *
     * 默认关闭（[setHudPreview] 打开）；与完整面板**各自独立**渲染，
     * 「HUD ↔ 面板互斥」的状态机在 C9 接入（本批只做预览）。
     */
    private var hudController: com.loyshowdown.app.overlay.hud.HudController? = null

    /**
     * 采集期是否隐藏全部悬浮 UI（开发者模式）。
     *
     * 只由 [setHarvestHudHidden] 改写；[showBattleOverlay] / [renderHud] 在入口处读它硬抑制，
     * 避免「hide 后被下一拍协议状态重新 show」的竞态。
     */
    @Volatile
    private var harvestUiHidden = false

    /** 最近一次速度线页模型（HUD 敌方速度区间来源；由装配层回灌）。 */
    private var lastSpeedPageModel: SpeedPageModel? = null

    /** 最近一次「窗口合并态」（HUD 的唯一输入；含出战位 / 面板缺口 / 协议回合）。 */
    private var lastMergedState: OverlayState? = null

    /** 是否由 HUD 主动抬起面板（true 期间不把面板压成幕布；面板收起时复位）。 */
    private var panelFromHud = false

    /** 截图失败回调（空帧/转换异常，2026-08-09）— 由 MainActivity 转发 Flutter 提示重试。 */
    var onCaptureError: ((String) -> Unit)? = null

    /**
     * 面板「反馈」上报出口（ADR-266 D2）：宿主（MainActivity）持 Hilt 注入的
     * `ErrorReportService`，收到诊断摘要后写匿名上报流（event=`overlay_user_feedback`）。
     * Service 不直接依赖 DI（非 Hilt 管理），也不因上报失败影响面板。
     */
    var onReportIssue: ((String) -> Unit)? = null

    /** 授权请求防抖时间戳（2026-08-09）：防止快速连点悬浮球导致授权窗叠窗/死循环。 */
    private var lastAuthRequestAt = 0L

    // ── 对局录制 + 离线分析（2026-08-29 · 场景识别精度/速度优化·真实样本采集） ──
    /** 独立对局录制管理器（MediaProjection + MediaRecorder 录 MP4，与实时截屏会话完全独立）。 */
    private var recordingManager: RecordingManager? = null

    /**
     * 触发录制专用 MediaProjection 授权（MainActivity 弹授权窗，独立 requestCode）。
     * 由悬浮球「开始录制」菜单调用；授权成功后 MainActivity 调 [setRecordingProjectionResult]。
     */
    var onNeedsRecordingProjectionAuth: (() -> Unit)? = null

    /**
     * 录制启动成功回调（2026-08-30 · 开始录制自动触发截图识别）：由 MainActivity 注册，
     * 在录制开始后复位场景识别（[LineupRecognitionViewModel.resetSceneRecognition]），
     * 使后续 [scheduleStartCapture] 的截图识别从「当前帧」重新投票，避免授权/切前台期间
     * 残留的旧 battle_* 投票误驱动战斗助手。
     */
    var onStartCaptureFromRecording: (() -> Unit)? = null

    /** 录制启动后自动截图识别的延时（回游戏/移动任务窗口期，确保截到游戏界面而非 App）。 */
    private val RECORD_START_CAPTURE_DELAY_MS = 1000L

    /** 录制启动后自动截图识别调度器（防重入：仅一次）。 */
    private val startCaptureHandler = android.os.Handler(android.os.Looper.getMainLooper())
    private var startCaptureRunnable: Runnable? = null

    /** 录制/分析菜单悬浮窗（long-press 悬浮球弹出）。 */
    private var recordingMenuView: View? = null

    /** 长按悬浮球 → 弹录制菜单 计时器。 */
    private var ballLongPressRunnable: Runnable? = null

    /**
     * 长按判定专用 Handler（单一实例，2026-08-30 修复）。
     *
     * 关键教训：postDelayed 与 removeCallbacks 必须使用【同一个 Handler 实例】。
     * 此前两处各自 new Handler(...)，导致消息的 target 与 remove 时的 target 不同，
     * removeCallbacks 永远取消不掉长按 runnable——即使点击很快也会在延时后
     * 延迟弹出「录制/分析」菜单。现统一改用本字段。
     */
    private val ballLongPressHandler = android.os.Handler(android.os.Looper.getMainLooper())

    /** 长按是否已触发（避免 ACTION_UP 再走一次点击截图）。 */
    private var ballLongPressFired = false

    /** 离线分析器（解码 MP4 逐帧喂识别链路）；非空 = 正在分析。 */
    private var offlineAnalyzer: OfflineAnalyzer? = null

    /**
     * 助手设置浮层卡（ADR-103 批 A3 · D1=B/D2 拍板 2026-10-12：长按球菜单「助手设置」打开）。
     */
    private var assistantSettingsView: View? = null

    /**
     * 军师档位变更回调（ADR-103 批 A3）：设置卡写入 prefs 后经本回调通知 MainActivity 调
     * `engineManager.setAdvisorGrade` **立即生效**（对局外为空操作，引擎管理器常驻）。
     */
    var onAdvisorGradeChanged: ((grade: String) -> Unit)? = null

    /**
     * 用户请求结束对局回调（2026-08-29 · 悬浮球对局中再次点击 → 确认后触发）。
     * 由 MainActivity 注册，负责清理引擎、隐藏浮窗、停止录制等收尾逻辑。
     */
    var onEndBattleRequested: (() -> Unit)? = null

    /** 结束对局确认弹窗（系统 Overlay，对局中点悬浮球弹出）。 */
    private var endBattleConfirmView: View? = null

    /** 录制/分析后台协程作用域（Main 调度，分析内部自行切 IO）。 */
    private val recorderScope = CoroutineScope(SupervisorJob() + Dispatchers.Main)

    // ── UsageStatsManager 前台应用轮询（ADR-13，2026-08-09）────

    /** 目标应用包名（由 Flutter 通过 setTargetPackage 设置）。 */
    private var targetPackageName: String = "com.tencent.nrc"

    /**
     * 上次判定的目标应用前台状态（事件流迟滞用，2026-08-28）。
     * 事件窗口内无新事件 = 界面未切换 → 沿用此值；null = 尚未建立初始判定。
     */
    private var lastKnownForeground: Boolean? = null

    /**
     * 最近一次 [isTargetAppForeground] 判定是否**可确定**（2026-09-03 新增）。
     * true = 事件流给出了确定前台（或沿用了确定的迟滞值）；
     * false = 无事件且无历史 → 无法判定（锁定决策据此放行，避免误锁）。
     */
    private var foregroundDeterminate = false

    /** 前台应用检测回调（目标应用进入前台时触发）— 由 MainActivity 设置。 */
    var onForegroundDetected: (() -> Unit)? = null

    /** 前台应用离开回调（目标应用从前台切走时触发）— 由 MainActivity 设置。 */
    var onForegroundLeft: (() -> Unit)? = null

    /** 前台轮询定时器。 */
    private var pollHandler: android.os.Handler? = null
    private val pollRunnable = object : Runnable {
        private var wasForeground = false

        override fun run() {
            val isForeground = isTargetAppForeground()
            // 前沿事件（进入/离开游戏）仅在本次判定**可确定**时触发（2026-09-03）：
            // 无法判定时 isForeground 为放行值 true，若照常触发会误报「进入游戏」并复位识别。
            if (foregroundDeterminate) {
                if (isForeground && !wasForeground) {
                    onForegroundDetected?.invoke()
                } else if (!isForeground && wasForeground) {
                    onForegroundLeft?.invoke()
                }
                // 前台切换沿：复位哨兵签名基准（跨应用画面不可比，回前台首帧必触发识别）
                if (isForeground != wasForeground) autoFrameSentinel.reset()
                wasForeground = isForeground
            }
            // 自动记录轮询节奏同步前台状态。
            // 自动记录已启用 = 用户在游戏内显式开启记录会话 → 视为仍在游戏中，持续轮询；
            // 仅手动模式才按 UsageStats 前台判定暂停轮询。原因：UsageStats 判定（30s 事件
            // 窗口 + 迟滞）在用户长时间驻留游戏时会误判为非前台，把战斗场景轮询挡死
            // （问题B根因：start() 后 active 被误翻转回 false，战斗浮窗永不显示）。
            autoRecordPoller.setForeground(if (autoRecordEnabled) true else isForeground)
            // 悬浮球锁定态同步（2026-09-03 语义见 [isBallLocked]）：
            // 未授权永不置灰；授权时仅可确定且非目标前台才置灰；无法判定放行不置灰。
            updateBallLock(isBallLocked())
            pollHandler?.postDelayed(this, POLL_INTERVAL_MS)
        }
    }

    /**
     * 检查目标应用是否在前台运行（2026-08-28 事件流口径重写）。
     *
     * 主判定：UsageStats **事件流**回放栈顶——倒序找第一条未被更晚 PAUSED 闭合的
     * ACTIVITY_RESUMED，其包名即当前前台应用。
     * 弃用旧「queryUsageStats 桶查询 + maxBy(lastTimeUsed)」作为主判定的原因：
     * lastTimeUsed 只在 resume 事件时更新——游戏内弹出 MIUI 权限框/游戏助手/剪贴板
     * 提示等系统界面（真实 Activity）后，这些包的 lastTimeUsed 反超游戏并持续领先，
     * maxBy 口径在用户回到游戏后仍判定「游戏不在前台」→ 悬浮球被误锁
     * （真机反馈：游戏内点球提示「请在游戏中使用该功能」）。
     *
     * 迟滞：30s 窗口内无任何事件 = 界面未发生切换 → 沿用上次判定结果。
     * 无法判定（无事件且无历史判定）时放行返回 true（不锁定，避免误报）——
     * 2026-09-03：同时弃用「仅首次回退桶查询」——桶查询在「最近 60s 无目标使用」
     * 或「最近用过本助手/其他应用」时同样误判（悬浮球恒灰/误锁），无法判定时直接放行。
     */
    private fun isTargetAppForeground(): Boolean {
        if (targetPackageName.isEmpty()) {
            // 无目标包配置 = 无法判定 → 放行（锁定决策不再采用陈旧 determinate 值）
            foregroundDeterminate = false
            return false
        }
        // ── 首选：无障碍窗口事件信号（系统级权威，2026-10-23 补）──
        // UsageStats 在本机型会假阴性（对局中判「非前台」⇒ 浮窗被抑制 2~3 回合）。
        // 有新鲜信号就以它为准；无信号时**不回落 UsageStats**（它正是假阴性来源），
        // 直接按「无法判定 = 放行」处理（fail-open，与既有口径一致）。
        ForegroundSignal.isTargetForeground(targetPackageName)?.let { resolved ->
            lastKnownForeground = resolved
            foregroundDeterminate = true
            return resolved
        }
        foregroundDeterminate = false
        return true
    }

    /** 旧 UsageStats 判定（保留为诊断/回退参考，不再参与浮窗显隐与球锁定）。 */
    @Suppress("unused")
    private fun isTargetAppForegroundByUsageStats(): Boolean {
        if (targetPackageName.isEmpty()) {
            foregroundDeterminate = false
            return false
        }
        return try {
            val usm = getSystemService(Context.USAGE_STATS_SERVICE) as UsageStatsManager
            val endTime = System.currentTimeMillis()
            // ── 主判定：事件流回放栈顶 ──
            //（存 Pair 而非持 Event 引用：getNextEvent 复用单实例对象，拷贝构造各 API 有差异）
            val events = mutableListOf<Pair<Int, String?>>()
            usm.queryEvents(endTime - EVENT_WINDOW_MS, endTime)?.let { slice ->
                val item = UsageEvents.Event()
                while (slice.hasNextEvent()) {
                    if (slice.getNextEvent(item)) {
                        events.add(item.eventType to item.packageName)
                    }
                }
            }
            if (events.isNotEmpty()) {
                val closed = mutableSetOf<String>()
                val resolved = events.asReversed().firstNotNullOfOrNull { (type, pkg) ->
                    when (type) {
                        UsageEvents.Event.ACTIVITY_PAUSED -> { pkg?.let { closed.add(it) }; null }
                        UsageEvents.Event.ACTIVITY_RESUMED -> pkg?.takeIf { it !in closed }
                        else -> null
                    }
                }?.let { it == targetPackageName }
                if (resolved != null) {
                    lastKnownForeground = resolved
                    foregroundDeterminate = true
                    return resolved
                }
            }
            // ── 迟滞：窗口内无事件 → 界面未切换，沿用上次判定（沿用值即确定值）──
            lastKnownForeground?.let {
                foregroundDeterminate = true
                return it
            }
            // ── 无法判定：无事件且无历史 → 放行不锁定 ──
            foregroundDeterminate = false
            true
        } catch (e: SecurityException) {
            // 未授权 PACKAGE_USAGE_STATS → 静默降级（不轮询）
            foregroundDeterminate = false
            false
        } catch (e: Exception) {
            foregroundDeterminate = false
            false
        }
    }

    /** 启动前台应用轮询（服务 onCreate 时调用）。 */
    private fun startForegroundPolling() {
        stopForegroundPolling()
        pollHandler = android.os.Handler(android.os.Looper.getMainLooper())
        pollHandler?.post(pollRunnable)
    }

    /** 停止前台应用轮询（服务 onDestroy 时调用）。 */
    private fun stopForegroundPolling() {
        pollHandler?.removeCallbacksAndMessages(null)
        pollHandler = null
    }

    /**
     * 是否已获得「使用情况访问」权限（PACKAGE_USAGE_STATS，系统特殊权限，2026-08-28）。
     * 口径修正（2026-09-03 真机反馈）：
     * - 弃用 AppOps.checkOpNoThrow：部分 ROM（HyperOS/MIUI）未在系统设置真实授权时
     *   该查询仍可能返回默认放行 → 门控误开启，前台检测又因未授权抛异常 → 悬浮球恒灰；
     * - 改为**真实 queryEvents 实测**：能查出事件（不抛 SecurityException）= 已授权；
     *   抛异常 = 未授权，与系统「使用情况访问」开关的真实状态保持一致。
     */
    private fun hasUsageAccessPermission(): Boolean = UsageAccess.isGranted(this)

    /**
     * 当前是否应锁定悬浮球（2026-09-03 修正语义，对齐用户预期）：
     * - 未授权「使用情况访问」→ **永不锁定**（前台无法判定，放行保持可用）；
     * - 已授权 → 仅当本次判定**可确定**且当前前台非目标应用时才锁定；
     * - 已授权但**无法判定**前台（事件窗口无事件且无历史判定）→ 放行不锁定，避免误锁。
     */
    /**
     * 悬浮球是否置灰锁定（2026-10-22 用户口径：**不再依赖「使用情况访问」，永不置灰**）。
     *
     * 背景：UsageStats 在 HyperOS 上时好时坏（游戏前台仍被判非前台 ⇒ 球灰掉点不动），
     * 用户明确「不稳定要了反而是累赘」⇒ 移除该门控，悬浮球始终可点。
     * 「切出游戏隐藏面板」改为由视觉链路 scene=null 收口（不再要求 UsageStats）。
     */
    private fun isBallLocked(): Boolean = false

    /**
     * 更新悬浮球锁定态视觉（2026-08-28 · 目标应用门控）。
     * 锁定 = 非目标应用：置灰半透明 + 点击弹提示；解除 = 恢复蓝色可点击。
     */
    private fun updateBallLock(locked: Boolean) {
        if (ballLocked == locked) return
        ballLocked = locked
        floatingBallView?.invalidate()
        android.util.Log.i("LoyFloating", "悬浮球锁定态=$locked")
    }

    // ── 自动记录轮询（全自动模式，2026-08-23，实施计划 §4.4）────────

    /** 自动记录轮询节奏控制器（只控节奏，不持截图/OCR）。 */
    private val autoRecordPoller = AutoRecordPoller()

    // ── 场景哨兵（实时性 v2 §5 阶段 C′，2026-08-28）────────────────
    // 对局内 200ms 档纯像素签名比对：画面无变化 → 跳过识别（零 OCR 成本），
    // 有变化 → 转发识别级（contentChanged=true）。签名计算含全图降采样（IO 级），
    // 在单线程 executor 串行执行（保帧序 + 实例字段安全），结果回投主线程。

    /** 自动帧哨兵（画面变化判定）。 */
    private val autoFrameSentinel = AutoFrameSentinel()

    /** 哨兵串行执行器（守护线程，服务销毁时 shutdown）。 */
    private val sentinelExecutor = java.util.concurrent.Executors.newSingleThreadExecutor { r ->
        Thread(r, "auto-frame-sentinel").apply { isDaemon = true }
    }

    /** 哨兵结果回投主线程 Handler（与 a11yTimeoutHandler 同策略：专用独立实例）。 */
    private val sentinelMainHandler = android.os.Handler(android.os.Looper.getMainLooper())

    /** 上次向识别级转发完整识别的时刻（静默兜底判定用）。 */
    private var lastAutoRecognitionAt = 0L

    /** 自动记录是否开启（由 MainActivity 按悬浮助手激活态设置，2026-08-31）。 */
    private var autoRecordEnabled = false

    /** 当前截图来源是否为自动轮询（用于 handleScreenshot 走对回调）。 */
    private var captureSourceIsAuto = false

    // ── 无障碍截屏超时兜底（2026-08-27 修复「识别中」永久卡死）────────
    // 主线程自增序号：每次发起无障碍截屏 +1；回调只处理 seq 与挂起值一致的帧，
    // 超时接管后迟到的旧帧被丢弃（防「回落投影出帧 + a11y 迟到帧」双识别竞争）。
    private var a11yCaptureSeq = 0

    /** 当前挂起等待回调的无障碍截屏请求序号；null = 无挂起请求。 */
    private var pendingA11ySeq: Int? = null

    /** 已调度的超时兜底任务（收到回调或服务销毁时取消）。 */
    private var pendingA11yTimeoutTask: Runnable? = null

    /** 超时调度专用主线程 Handler（独立于 pollHandler，避免 removeCallbacksAndMessages 互清）。 */
    private val a11yTimeoutHandler = android.os.Handler(android.os.Looper.getMainLooper())

    /** 自动记录识别完成回调（由 MainActivity 设置，实际转发到 VM 复位）。 */
    var onAutoRecognitionDone: ((Boolean) -> Unit)? = null

    // ── Debug overlay（2026-08-28 识别区域可视化调试）────────────────

    /** Debug overlay view（null = 未开启）。 */
    private var debugOverlayView: DebugOverlayView? = null

    /** Debug overlay 是否已添加到 WindowManager。 */
    private var debugOverlayAdded = false

    /**
     * 开启/关闭 debug overlay（叠加在游戏画面上的识别区域矩形 + OCR 文本）。
     *
     * 实际实现效果：全屏半透明 overlay，view 以 250ms 自刷新轮询 DebugOverlayData，
     * 绘制标定区域矩形（当前场景高亮 + 横幅区橙色强调）+ 全局 OCR 文本框 + 场景/横幅信息。
     * 由 FloatingBattleTestScreen 或 SettingsScreen 调用。
     *
     * 开启即写入全量标定区域（2026-08-29）：此前数据仅由识别管线在识别完成后写入，
     * 开关打开时数据为空、又无自刷新 → 画面一片透明「显示不出来」。现在开关一开
     * 就能看到所有标定框位置（按 real display 尺寸吸附家族），不等识别。
     */
    fun setDebugOverlayEnabled(enabled: Boolean) {
        if (enabled && debugOverlayView == null) {
            val view = DebugOverlayView(this)
            val params = WindowManager.LayoutParams(
                WindowManager.LayoutParams.MATCH_PARENT,
                WindowManager.LayoutParams.MATCH_PARENT,
                WindowManager.LayoutParams.TYPE_APPLICATION_OVERLAY,
                WindowManager.LayoutParams.FLAG_NOT_FOCUSABLE or
                    WindowManager.LayoutParams.FLAG_NOT_TOUCHABLE or
                    WindowManager.LayoutParams.FLAG_LAYOUT_IN_SCREEN or
                    WindowManager.LayoutParams.FLAG_LAYOUT_NO_LIMITS,
                android.graphics.PixelFormat.TRANSLUCENT,
            ).apply {
                // 克服屏幕左侧挖孔（display cutout，本机 insets=134px）：默认 Application
                // Overlay 窗口会「避开挖孔」而缩小可用区域，但标定基准 loadDebugCalibration
                // 用的是含挖孔的 getRealSize()（2670x1200）。二者基准不一致 → view 宽度比
                // getRealSize() 小 134px，画出的标定框相对真实物理屏整体右移+横向压缩
                // （表现为「横幅标定时贴左缘、游戏中却离边缘一段距离」）。此模式让窗口
                // 覆盖含挖孔的真实物理全屏，使 view 尺寸与 getRealSize() 严格一致（2026-08-29）。
                layoutInDisplayCutoutMode =
                    WindowManager.LayoutParams.LAYOUT_IN_DISPLAY_CUTOUT_MODE_ALWAYS
            }
            try {
                windowManager.addView(view, params)
                debugOverlayView = view
                debugOverlayAdded = true
                loadDebugCalibration()
                android.util.Log.i("LoyFloating", "Debug overlay 已开启")
            } catch (e: Exception) {
                android.util.Log.e("LoyFloating", "Debug overlay 添加失败: ${e.message}")
            }
        } else if (!enabled && debugOverlayView != null) {
            debugOverlayView?.let {
                try {
                    windowManager.removeView(it)
                } catch (_: Exception) {}
            }
            debugOverlayView = null
            debugOverlayAdded = false
            DebugOverlayData.clear()
            android.util.Log.i("LoyFloating", "Debug overlay 已关闭")
        }
    }

    /**
     * 旋转时重建 debug overlay 窗口（2026-08-29）。
     *
     * overlay 的框位置按 view 尺寸 × 标定比例换算，view 尺寸必须与屏幕严格一致；
     * TYPE_APPLICATION_OVERLAY 窗口旋转后偶发未按新方向 relayout（残留旧方向尺寸，
     * 框被压缩/偏移到屏幕中部），重建窗口保证尺寸正确并重载标定。
     */
    override fun onConfigurationChanged(newConfig: android.content.res.Configuration) {
        super.onConfigurationChanged(newConfig)
        if (debugOverlayView != null) {
            try {
                windowManager.removeView(debugOverlayView)
            } catch (_: Exception) {}
            debugOverlayView = null
            setDebugOverlayEnabled(true)
            android.util.Log.i("LoyFloating", "Debug overlay 随屏幕旋转重建")
        }
    }

    /**
     * 加载全量标定区域写入 [DebugOverlayData]（debug overlay 开启时调用）。
     *
     * 尺寸取 real display（横竖屏均可：snapFamily 按长短边比吸附，区域本身存比例坐标，
     * 方向换算由 view 绘制时处理）。加载失败静默——view 会显示「标定区域未加载」提示。
     */
    private fun loadDebugCalibration() {
        try {
            val size = android.graphics.Point()
            @Suppress("DEPRECATION")
            windowManager.defaultDisplay.getRealSize(size)
            val loader = com.loyshowdown.app.service.RegionConfigLoader(applicationContext)
            val calib = loader.loadCalibrationRegions(size.x, size.y) ?: return
            DebugOverlayData.calibrationRegions = calib.mapValues { (_, cr) ->
                DebugOverlayData.RegionInfo(
                    id = cr.id,
                    scene = cr.scene,
                    leftRatio = cr.leftRatio,
                    topRatio = cr.topRatio,
                    widthRatio = cr.widthRatio,
                    heightRatio = cr.heightRatio,
                    rotation = cr.rotation,
                )
            }
            android.util.Log.i(
                "LoyFloating",
                "Debug overlay 标定加载: ${calib.size} regions ($size.x x $size.y)",
            )
        } catch (e: Exception) {
            android.util.Log.w("LoyFloating", "Debug overlay 标定加载失败: ${e.message}")
        }
    }

    /** 刷新 debug overlay（识别完成后调用，触发重绘）。 */
    fun invalidateDebugOverlay() {
        debugOverlayView?.invalidate()
    }

    /** 停止自动记录轮询（切回手动模式时由 MainActivity 调用，2026-08-28 拆出）。 */
    private fun stopAutoRecordInternal() {
        autoRecordPoller.stop()
        autoFrameSentinel.reset()
        lastAutoRecognitionAt = 0L
    }

    // ── 场景哨兵（实时性 v2 §5 阶段 C′）────────────────────────

    /**
     * 哨兵处理自动帧：
     * - 后台（[sentinelExecutor]）计算帧签名差；
     * - 有变化（或静默超时兜底）→ 转发识别级 [onAutoScreenshotCaptured]（contentChanged=true）
     *   并刷新 [lastAutoRecognitionAt]；
     * - 无变化 → [autoRecordPoller.notifyFrameSkipped]（对局内 200ms 后再哨兵，零识别成本）。
     */
    private fun processAutoFrameBySentinel(bitmap: Bitmap) {
        val silenceExceeded =
            System.currentTimeMillis() - lastAutoRecognitionAt > MAX_AUTO_SILENCE_MS
        sentinelExecutor.execute {
            val changed = silenceExceeded || autoFrameSentinel.onFrame(bitmap)
            sentinelMainHandler.post {
                if (!autoRecordEnabled) return@post
                if (changed) {
                    lastAutoRecognitionAt = System.currentTimeMillis()
                    onAutoScreenshotCaptured?.invoke(bitmap, true)
                } else {
                    autoRecordPoller.notifyFrameSkipped()
                }
            }
        }
    }

    /**
     * 设置自动记录开关（记录模式切换时由 MainActivity 调用）。
     *
     * 实际实现效果：
     * - 开启：启动轮询节奏控制器；下一次目标应用前台轮询即触发一次截图+识别。
     * - 关闭：停止轮询并清除挂起回调，恢复仅事件驱动（点击悬浮球）。
     */
    fun setAutoRecordEnabled(enabled: Boolean) {
        if (autoRecordEnabled == enabled) return
        autoRecordEnabled = enabled
        android.util.Log.i("LoyFloating", "setAutoRecordEnabled=$enabled")
        if (enabled) autoRecordPoller.start() else stopAutoRecordInternal()
    }

    /** 自动记录开关是否开启（供 MainActivity 查询）。 */
    val isAutoRecordEnabled: Boolean get() = autoRecordEnabled

    /**
     * 自动记录单轮识别完成复位（由 MainActivity 转发 VM 的 onAutoRecognitionDone）。
     * 传 true 表示本轮稳定识别到对局场景，用于空闲降频判断。
     */
    fun notifyAutoRecognitionDone(detectedBattle: Boolean) {
        autoRecordPoller.notifyRecognitionDone(detectedBattle)
        onAutoRecognitionDone?.invoke(detectedBattle)
    }

    /**
     * 对局态驱动轮询档位（会话态驱动，2026-09-10）。
     *
     * 由 MainActivity 转发识别侧会话态（[com.loyshowdown.feature.battleui.contract.FloatingBattleSessionContract.inBattle]）：
     * 对局中（首发/对战/结算）恒定 200ms 轮询、永不降频——横幅/技能面板仅在动画瞬间可见，
     * 档位一旦被单帧误判坠到 3s/8s，动画段整段漏拍 → 回合推不动。
     */
    fun setBattleActive(battleActive: Boolean) {
        autoRecordPoller.setBattleActive(battleActive)
    }

    /**
     * 自动模式截屏入口：不弹出「识别中」首发浮窗（与手动 [captureScreen] 区别），
     * 仅在已授权时截图并标记来源为自动。
     *
     * 双后端策略（2026-08-27 ·「无障碍为主 + 投影兜底」）：
     * 无障碍截屏可用时直接用（免投影授权），不可用且未授权则返回 false
     * （轮询下一轮重试，不触发授权弹窗打扰用户）。
     */
    private fun captureScreenAuto(): Boolean {
        // ADR-437：画面识别关闭 = 纯协议模式——自动轮询不截图、不碰授权（静默降级）。
        if (!VisionCapturePrefs.isEnabled(this)) return false
        if (tryAccessibilityBackend(manual = false)) {
            trackScanTrigger(manual = false)
            return true
        }
        if (!screenCaptureManager.isAuthorized) return false
        captureSourceIsAuto = true
        screenCaptureManager.captureScreenshot()
        trackScanTrigger(manual = false)
        return true
    }

    /**
     * ADR-048 F-5：识别触发票记（`assistant_scan_trigger`）。
     *
     * `trigger` 区分手动/自动：自动记录模式无需用户操作，**不代表用户意图**——
     * 混在一起会把「助手被使用」的渗透率算高，故必须分开记。
     */
    private fun trackScanTrigger(manual: Boolean) {
        runCatching {
            eventTrackRepository().trackEvent(
                TrackEvents.ASSISTANT_SCAN_TRIGGER,
                com.google.gson.JsonObject().apply {
                    addProperty("trigger", if (manual) "manual" else "auto")
                },
            )
        }
    }

    /** 埋点仓库（本 Service 非 Hilt 管理，经 EntryPoint 惰性取用；失败静默不阻断识别）。 */
    private fun eventTrackRepository(): EventTrackRepository =
        EntryPointAccessors.fromApplication(
            applicationContext,
            FloatingBallEntryPoint::class.java,
        ).eventTrackRepository()

    // ── ADR-266 D2：面板「反馈」——诊断摘要（剪贴板 + 上报）────────────��─────

    /**
     * 收集当前一局的**可读诊断摘要**：阶段机 / 纪元 / 回合 / 名单条数 / 采集健康。
     *
     * 口径边界（L1-019）：只陈述**已观测事实**，不推断原因、不填默认值——
     * 缺数据的项写「未获取」而不是 0。
     */
    private fun buildOverlayDiagnostics(): String {
        val probe = ProtocolCaptureProbe.state.value
        val phase = ProtocolSessionPhase.state.value
        fun count(value: String): Int = value.split(' ').count { it.isNotBlank() }
        val myLineup = count(probe.myLineup)
        val enemyLineup = count(probe.enemyLineup)
        return buildString {
            appendLine("[悬浮助手诊断]")
            appendLine("时间=${java.text.SimpleDateFormat("yyyy-MM-dd HH:mm:ss", java.util.Locale.US).format(java.util.Date())}")
            appendLine("阶段=${phase.phase} userEntered=${phase.userEntered} epoch=${phase.epoch}")
            appendLine("回合=${probe.roundNo}（hint=${probe.turn}）")
            appendLine("名单: 我方=${if (myLineup > 0) "$myLineup 只" else "未获取"} 敌方=${if (enemyLineup > 0) "$enemyLineup 只" else "未获取"}")
            appendLine("技能池=${probe.skillPools.size} 动作行=${probe.protocolActions.size} 回合组=${probe.protocolRounds.size} 效果账=${probe.effects.size}")
            appendLine("身份: viewMode=${probe.viewMode.ifBlank { "未判定" }} 覆盖=${probe.viewModeOverride ?: "自动"} pid=${probe.myPlayerId} 规则=${probe.identityRule.ifBlank { "未获取" }}")
            appendLine(
                "采集: running=${probe.running} stalled=${probe.captureStalled} " +
                    "noTraffic=${probe.noTraffic} silent=${probe.protocolSilent}(${probe.protocolSilentSeconds}s) " +
                    "error=${probe.error ?: "无"}",
            )
            appendLine("面板形态=${battleOverlayWindow?.currentPanelForm() ?: "未创建"}")
            // ADR-437：纯协议模式下用户反馈常问「为什么没有横幅识别」——诊断摘要带上状态。
            // 注：本行在 `buildString { }` 内，`this` 是 StringBuilder，必须显式指向 Service。
            appendLine("画面识别=${if (VisionCapturePrefs.isEnabled(this@FloatingBallService)) "开" else "关（纯协议模式，不读屏）"}")
        }
    }

    /**
     * 面板「反馈」：把诊断摘要复制到剪贴板 + 转发宿主上报一条。
     *
     * 为什么两路都做：复制让用户能立刻贴给支持（不依赖网络/权限），上报让研发侧
     * 能在匿名错误流里看到同一份摘要（event=`overlay_user_feedback`，宿主注入的
     * `ErrorReportService` 实现）。任一路失败都不阻断另一路，也不弹错误弹窗
     * （浮窗是辅助面，不能盖住游戏）。
     */
    private fun reportOverlayDiagnostics() {
        val text = runCatching { buildOverlayDiagnostics() }.getOrElse {
            android.util.Log.w("LoyFloating", "诊断摘要构造失败: ${it.message}")
            "[悬浮助手诊断] 摘要构造失败: ${it.message}"
        }
        val copied = runCatching {
            val cm = getSystemService(android.content.ClipboardManager::class.java)
            cm?.setPrimaryClip(android.content.ClipData.newPlainText("悬浮助手诊断", text))
            cm != null
        }.getOrDefault(false)
        // 2026-12-24 反馈引导批：登记「本局点过反馈」→ 协议结算时弹「补充描述」卡片
        // （对齐 Windows 参照实现）；主通道改 POST /feedback（assistant_report，诊断文本
        // 入 description/env_info）拿 feedbackId 供局末补充挂线程——未登录/失败回退既有
        // /client-errors 匿名链（下方不变），pending 仍登记（feedbackId=null → 提交时回退）。
        val clickEpoch = ProtocolSessionPhase.state.value.epoch
        pendingFeedbackNote = PendingFeedbackNote(
            feedbackId = null,
            epoch = clickEpoch,
            diagnosticsText = text,
        )
        protocolPanelScope.launch {
            val id = uploadFeedbackReport(text, clickEpoch)
            // 仅当还是同一次点击的 pending 时回写 id（防新点击/新局竞态覆盖）。
            val cur = pendingFeedbackNote
            if (cur != null && cur.epoch == clickEpoch && cur.feedbackId == null && id != null) {
                pendingFeedbackNote = cur.copy(feedbackId = id)
            }
        }
        // ADR-270 P2：优先宿主回调（可带上下文），否则经 EntryPoint 自取上报器——
        // 不再依赖 Activity 存活/连接时序（实机 2026-11-04 forwarded=false 根因）。
        val viaCallback = onReportIssue?.let { cb -> runCatching { cb(text) }.isSuccess } == true
        val viaEntryPoint = if (viaCallback) {
            false
        } else {
            runCatching {
                val reporter = overlayErrorReporter(this) ?: return@runCatching false
                reporter.report(
                    event = "overlay_user_feedback",
                    level = "warning",
                    message = text,
                )
                true
            }.getOrDefault(false)
        }
        val forwarded = viaCallback || viaEntryPoint
        android.util.Log.i(
            "LoyFloating",
            "[OVW#WIRE] feedback callback=${onReportIssue != null} " +
                "viaCallback=$viaCallback viaEntryPoint=$viaEntryPoint",
        )
        android.util.Log.i("LoyFloating", "[OVW#FEEDBACK] copied=$copied forwarded=$forwarded\n$text")
        android.os.Handler(mainLooper).post {
            android.widget.Toast.makeText(
                this,
                if (forwarded) "诊断已上报，可粘贴给支持" else if (copied) "诊断已复制到剪贴板" else "诊断已记录到日志",
                android.widget.Toast.LENGTH_SHORT,
            ).show()
        }
    }

    /** 本局「反馈」点击回执（悬浮助手反馈引导批）：feedbackId=POST /feedback 响应 id（未登录/失败为 null）。 */
    private data class PendingFeedbackNote(
        val feedbackId: Int?,
        val epoch: Long,
        val diagnosticsText: String,
    )

    @Volatile
    private var pendingFeedbackNote: PendingFeedbackNote? = null

    /**
     * 点击时主通道：POST /feedback（type=assistant_report，requireAuth）→ 返回 feedback id。
     * 失败/未登录返回 null（匿名链 + 局末回退通道兜底）；诊断文本不脱敏再传——它由
     * [buildOverlayDiagnostics] 单点构造，只含阶段机/纪元/回合/技能池等结构化摘要（无账号键）。
     */
    private suspend fun uploadFeedbackReport(text: String, epoch: Long): Int? = runCatching {
        val repo = overlayFeedbackRepository(this) ?: return null
        val token = overlayAuthRepository(this)?.getAccessTokenValue() ?: return null
        val envInfo = org.json.JSONObject().apply {
            put("source", "overlay-feedback-button")
            put("epoch", epoch)
            put("diagnostics", text)
        }.toString()
        val body = com.google.gson.JsonObject().apply {
            addProperty("feedback_type", "assistant_report")
            addProperty("description", text)
            addProperty("env_info", envInfo)
        }
        val response = requireNotNull(overlayFeedbackApi(this)).submitFeedback(body, token)
        if (!response.isSuccessful) {
            android.util.Log.w("LoyFloating", "[反馈引导] POST /feedback 失败 HTTP ${response.code()}（回退匿名链）")
            return null
        }
        response.body()?.get("id")?.takeIf { !it.isJsonNull }?.asInt
    }.onFailure {
        android.util.Log.w("LoyFloating", "[反馈引导] POST /feedback 异常（回退匿名链）: ${it.message}")
    }.getOrNull()

    /**
     * 局末补充卡片提交（悬浮助手反馈引导批；对齐 Windows `reportIssueNote` 回传分支）。
     *
     * 通道：本局点击已建 assistant_report 条目 → `POST /feedback/{id}/messages` 挂同一条
     * 反馈线程（服务端把 tags 去重合并到父条目，管理端据此筛选）；无 id（未登录/上传失败）
     * → 独立 assistant_report 条目（description 带 [局末补充] 前缀关联）；仍失败 → 匿名
     * /client-errors 兜底（管理端 DiagnosticsView 可见）。收场统一走 [resetAssistantWindows]。
     */
    private fun submitFeedbackNote(rawTags: List<String>, rawNote: String) {
        val pf = pendingFeedbackNote
        pendingFeedbackNote = null
        battleOverlayWindow?.dismissFeedbackPrompt()
        val tags = OverlayFeedbackNote.normalizeTags(rawTags)
        val note = rawNote.trim()
        if (tags.isEmpty() && note.isEmpty()) {
            resetAssistantWindows("局末补充·跳过")
            android.os.Handler(mainLooper).post {
                android.widget.Toast.makeText(this, getString(R.string.overlay_feedback_skipped), android.widget.Toast.LENGTH_SHORT).show()
            }
            return
        }
        val content = OverlayFeedbackNote.buildMessageContent(tags, note)
        protocolPanelScope.launch {
            var ok = false
            runCatching {
                val repo = overlayFeedbackRepository(this@FloatingBallService)
                val token = overlayAuthRepository(this@FloatingBallService)?.getAccessTokenValue()
                if (repo == null || token == null) return@runCatching
                val fid = pf?.feedbackId
                if (fid != null) {
                    repo.reply(fid, content, token, tags)
                    ok = true
                    android.util.Log.i("LoyFloating", "[反馈引导] 局末补充已挂反馈 #$fid（标签: ${tags.joinToString("/")}, 字数=${note.length}）")
                } else {
                    val envInfo = org.json.JSONObject().apply {
                        put("source", "overlay-feedback-note")
                        put("tags", org.json.JSONArray(tags))
                        put("note", note)
                        put("epoch", pf?.epoch ?: -1L)
                        put("diagnostics", pf?.diagnosticsText ?: "")
                    }.toString()
                    val body = com.google.gson.JsonObject().apply {
                        addProperty("feedback_type", "assistant_report")
                        addProperty(
                            "description",
                            "${OverlayFeedbackNote.STANDALONE_PREFIX} ${content.take(200)}",
                        )
                        addProperty("env_info", envInfo)
                    }
                    val response = requireNotNull(overlayFeedbackApi(this@FloatingBallService))
                        .submitFeedback(body, token)
                    ok = response.isSuccessful
                    android.util.Log.i(
                        "LoyFloating",
                        "[反馈引导] 局末补充按独立条目上传 HTTP ${response.code()}",
                    )
                }
            }.onFailure {
                android.util.Log.w("LoyFloating", "[反馈引导] 局末补充上传异常: ${it.message}")
            }
            if (!ok) {
                // 匿名兜底：诊断/反馈事件同一管理端（DiagnosticsView），文字不丢。
                runCatching {
                    overlayErrorReporter(this@FloatingBallService)?.report(
                        event = "overlay_feedback_note",
                        level = "info",
                        message = content,
                    )
                }
            }
            kotlinx.coroutines.withContext(kotlinx.coroutines.Dispatchers.Main) {
                resetAssistantWindows("局末补充·收场")
                android.widget.Toast.makeText(
                    this@FloatingBallService,
                    getString(if (ok) R.string.overlay_feedback_note_sent else R.string.overlay_feedback_note_fallback),
                    android.widget.Toast.LENGTH_SHORT,
                ).show()
            }
        }
    }

    // ── 双截屏后端（2026-08-27 ·「无障碍为主 + 投影兜底」，ADR-030 附带决策）──

    /**
     * 尝试无障碍截屏后端（API 30+ 且系统设置已开启服务时）。
     *
     * 实际实现效果：
     * - 可用 → 立即受理，帧到达后按来源分流 [handleScreenshot]；
     *   单次抓帧失败仍回落 MediaProjection 一次（failover 不设多级递归，
     *   投影侧失败走既有 onCaptureError 提示终止）。
     * - 手动来源先弹「识别中」浮窗（与旧逻辑等价：不等解码完，避免「点了没反应」）。
     * - **超时兜底（2026-08-27）**：受理后 [A11Y_CAPTURE_TIMEOUT_MS] 内未收到任何回调
     *  （HyperOS 静默丢帧：onSuccess/onFailure 均不触发），主动回落 MediaProjection，
     *   杜绝「识别中」浮窗永久卡死。
     * - **序号去重**：超时接管后迟到的 a11y 回调帧直接丢弃，
     *   防止「投影已出帧 + a11y 迟到帧」触发双次识别。
     *
     * @return true = 请求已被后端受理（异步结果）；false = 服务不可用，调用方走投影。
     */
    private fun tryAccessibilityBackend(manual: Boolean): Boolean {
        if (!AccessibilityCaptureService.isAvailable) return false
        // 2026-08-30：不再在截图前弹「识别中」面板——面板会被无障碍截屏连帧截进识别图，
        // 污染标定区域导致永远识别错误；识别反馈延后到截图帧拿到之后（见 handleScreenshot）。
        val seq = ++a11yCaptureSeq
        pendingA11ySeq = seq
        val accepted = AccessibilityCaptureService.takeScreenshot { bitmap ->
            // AccessibilityCaptureService 保证回调已投递主线程；此处做过期请求过滤
            if (pendingA11ySeq != seq) {
                android.util.Log.i("LoyFloating", "忽略过期的无障碍截屏回调 seq=$seq")
                return@takeScreenshot
            }
            cancelA11yFallbackTimeout()
            if (bitmap != null) {
                android.util.Log.i("LoyFloating", "无障碍截屏成功 ${bitmap.width}x${bitmap.height}")
                captureSourceIsAuto = !manual
                handleScreenshot(bitmap)
            } else {
                android.util.Log.w("LoyFloating", "无障碍截屏返回空，回落 MediaProjection 兜底")
                captureViaProjection(manual, allowAuthTrigger = manual)
            }
        }
        if (accepted) {
            scheduleA11yFallbackTimeout(seq, manual)
        } else {
            pendingA11ySeq = null
            hideLineupPanel()
        }
        return accepted
    }

    /** 调度无障碍截屏超时兜底：到期仍未收到该 [seq] 的回调则视为丢帧，回落投影。 */
    private fun scheduleA11yFallbackTimeout(seq: Int, manual: Boolean) {
        cancelA11yFallbackTimeout()
        val task = Runnable {
            if (pendingA11ySeq != seq) return@Runnable
            pendingA11ySeq = null
            android.util.Log.w(
                "LoyFloating",
                "无障碍截屏 ${A11Y_CAPTURE_TIMEOUT_MS}ms 无回调（疑似系统静默丢帧），回落 MediaProjection"
            )
            // 与正常空帧回落同语义：手动来源允许拉授权窗（比无限卡「识别中」好），
            // 自动来源只静默尝试已授权的投影，绝不意外弹窗
            captureViaProjection(manual, allowAuthTrigger = manual)
        }
        pendingA11yTimeoutTask = task
        a11yTimeoutHandler.postDelayed(task, A11Y_CAPTURE_TIMEOUT_MS)
    }

    /** 取消挂起的超时兜底任务（收到正常回调 / 服务销毁时调用）。 */
    private fun cancelA11yFallbackTimeout() {
        pendingA11yTimeoutTask?.let { a11yTimeoutHandler.removeCallbacks(it) }
        pendingA11yTimeoutTask = null
    }

    /**
     * 投影后端兜底路径。未授权时视 [allowAuthTrigger] 决定是否拉起授权流程：
     * - 手动点击允许触发授权（含防抖、projectionRequestedFromBall 标记自动退回游戏）；
     * - 自动轮询 / 回落链路只静默跳过，绝不意外弹窗。
     */
    private fun captureViaProjection(manual: Boolean, allowAuthTrigger: Boolean) {
        if (!screenCaptureManager.isAuthorized) {
            if (allowAuthTrigger && manual) triggerProjectionAuthFromBall()
            return
        }
        // 2026-08-30：不再在截图前弹「识别中」面板（同上，避免面板被截屏截进识别图）；
        // 识别反馈延后到 handleScreenshot 拿到干净帧之后。
        captureSourceIsAuto = !manual
        screenCaptureManager.captureScreenshot()
    }

    /**
     * 触发投影授权（点击悬浮球发起）：2s 防抖防授权窗叠窗（历史死循环 bug 一环），
     * 标记 projectionRequestedFromBall 使授权成功后自动退回游戏界面。
     */
    private fun triggerProjectionAuthFromBall() {
        val now = System.currentTimeMillis()
        if (now - lastAuthRequestAt < 2000) {
            android.util.Log.w("LoyFloating", "captureScreen: 授权请求防抖，忽略本次点击")
            return
        }
        lastAuthRequestAt = now
        projectionRequestedFromBall = true
        onNeedsProjectionAuth?.invoke()
    }

    inner class LocalBinder : Binder() {
        fun getService(): FloatingBallService = this@FloatingBallService
    }

    override fun onBind(intent: Intent?): IBinder = binder

    override fun onCreate() {
        super.onCreate()
        instance = this
        windowManager = getSystemService(WINDOW_SERVICE) as WindowManager
        screenCaptureManager = ScreenCaptureManager(this)
        screenCaptureManager.initialize()
        // 投影终止（通知栏「停止」/系统静默回收）→ 悬浮球**保留**，下次点击自动重新授权：
        // onStop 已置空 mediaProjection → isAuthorized=false → 点击悬浮球时
        // captureScreen() 走 onNeedsProjectionAuth 弹 MediaProjection 授权窗，无需停止服务。
        //（2026-08-09 用户确认：覆盖原「停止投影 → 同步停止悬浮服务」逻辑，
        //   避免刚授权跳回游戏后系统静默停止投影导致悬浮球直接消失。）
        screenCaptureManager.onScreenshotCaptured = { bitmap ->
            handleScreenshot(bitmap)
        }
        // 首发选择面板：确认（阵容确认→自动分析）/取消回调在 showLineupPanel 时由 MainActivity 转发
        // 注意：apply 块内不带限定符的名字优先解析为 LineupSelectionPanel 自身的成员，
        // 而 panel 与 Service 都定义了 onAnalyzeLineup，直接写 onAnalyzeLineup
        // 会解析到 panel 自己的属性 → lambda 调用自身 → StackOverflowError 闪退
        //（历史教训 2026-08-08：点击「进入首发选择」后 FATAL EXCEPTION 无限递归）。
        // 故统一用 this@FloatingBallService 显式限定，指向 Service 的回调属性。
        //（ADR-032 2026-08-30：面板 onConfirm 已移除——两次确认改为
        //  result 态「确认」→ onAnalyzeLineup（自动分析）→ lead 态「好的」收起。）
        lineupPanel = LineupSelectionPanel(this).apply {
            onAnalyzeLineup = { payload ->
                // 用户确认过 ⇒ 本局面板不再接受任何自动重渲染（保护其手动选择）。
                protocolPanelConfirmed = true
                val hostCallback = this@FloatingBallService.onAnalyzeLineup
                if (hostCallback != null) {
                    hostCallback.invoke(payload)
                } else {
                    // 2026-11-27 真机：薄壳（WebShellActivity）不创建 MainActivity ⇒ 宿主回调
                    // 为空 ⇒ 点「确认」静默无动作（用户报「点确认没反应」）。服务侧兜底，
                    // 与 MainActivity 共用 StarterAnalysisHelper.analyzeText（L2-011）。
                    android.util.Log.i(
                        "LoyFloating",
                        "阵容确认：宿主未接线（薄壳路径）⇒ 服务侧处理分析",
                    )
                    analyzeLeadPayloadInService(payload)
                }
            }
            onCancel = {
                this@FloatingBallService.onLineupCanceled?.invoke()
            }
            // ADR-183 批4：「好的」是面板自己摘窗口，不经 hideLineupPanel ⇒ 必须在此登记
            // 「面板不在屏」并停观察者，否则阶段机永久停在 STARTER、战斗浮窗不显示。
            onHidden = {
                stopProtocolPanelObserver()
                // 本局面板已被用户收起/确认 ⇒ 记下纪元，观察者刷新不再自动重开。
                protocolPanelDismissedEpoch = ProtocolSessionPhase.state.value.epoch
                protocolPanelConfirmed = false
                protocolPanelHadCandidates = false
                protocolPanelEpochShown = -1L
                if (ProtocolCaptureProbe.state.value.running) {
                    ProtocolSessionPhase.onPanelVisibility(false)
                }
            }
        }
        // ── C 形态 HUD（多窗；默认关闭，独立于完整面板）──
        hudController = com.loyshowdown.app.overlay.hud.HudController(this).also { hud ->
            // 技能池选中 → 抬起完整面板（HUD 信息不足时的补充入口，用户 2026-11-09 定）
            hud.onPoolSelect = { openPanelFromHud() }
        }

        // ── 悬浮窗窗口（ComposeView 渲染，2026-08-23 架构一致性重做）──
        battleOverlayWindow = BattleOverlayWindow(this).apply {
            // 用户在浮窗执行操作（技能选择/换人/AI确认）→ 转发到 MainActivity → 引擎管理器
            onAction = { actionJson -> this@FloatingBallService.onBattleAction?.invoke(actionJson) }
            // 推断页（ADR-206 D2）：模型重建与三场景演算都经 MainActivity 的装配层，
            // 服务不持引擎会话（本服务只做窗口/采集）。
            onInferenceDirty = { state -> this@FloatingBallService.onInferenceDirty?.invoke(state) }
            // ADR-206 §7/B6：页浏览埋点（`overlay_page` 已登记 events.json；服务持 tracker）。
            onPageView = { page, layout, ia ->
                runCatching {
                    eventTrackRepository().trackEvent(
                        TrackEvents.OVERLAY_PAGE,
                        com.google.gson.JsonObject().apply {
                            addProperty("page", page)
                            addProperty("action", "view")
                            addProperty("layout", layout)
                            addProperty("ia", ia)
                        },
                    )
                }
            }
            onRequestVariants = { req, state ->
                this@FloatingBallService.onSkillVariantsRequested?.invoke(req, req.skillKey, state)
            }
            // HUD 与面板消费**同一份**合并态（出战位/缺口/回合都在 render 内合并出来）。
            // 注意：这里不能用字段初始化器赋值——Kotlin 字段初始化顺序会把它覆盖成空 lambda。
            onMergedState = { merged ->
                lastMergedState = merged
                publishEngineContextToPanelExtras(merged)
                // 采集期硬抑制：这条是每拍都会跑的重绘入口，必须在这里拦（hide 会被它立刻重建）
                if (!harvestUiHidden) hudController?.render(merged, lastSpeedPageModel)
            }
            // ADR-266 D2：形态切换——写设置单源（SettingsDataStore），服务订阅后回灌窗口。
            // 面板不持第二份真相，设置页与面板头始终显示同一个值（L1-016）。
            onTogglePanelForm = {
                panelFormJob = protocolPanelScope.launch {
                    val next = if (battleOverlayWindow?.currentPanelForm() == "b") "a" else "b"
                    runCatching {
                        com.loyshowdown.core.data.SettingsDataStore
                            .setPanelForm(this@FloatingBallService, next)
                    }.onFailure {
                        android.util.Log.w("LoyFloating", "面板形态写入失败: ${it.message}")
                    }
                }
            }
            // ADR-266 D2：反馈——上报一条诊断摘要 + 复制到剪贴板（用户可自行粘贴给支持）。
            onReportIssue = { reportOverlayDiagnostics() }
            // 2026-12-24 反馈引导批：局末补充卡片提交（tags+note；皆空=跳过）→ 上传 + 收场。
            onFeedbackNoteSubmit = { tags, note -> submitFeedbackNote(tags, note) }
            // ADR-414 AD-3 三砍③（2026-11-26）：**面板内不再挂模式仲裁入口**——模式判定改由
            // 显示层 `BattleViewModeMachine` 稳定自动识别（正证粘滞 + 单向升格），
            // 探针覆盖单源（`ProtocolCaptureProbe.setViewModeOverride`）只留诊断侧使用。
        }
        // 面板形态（2026-11-03 P1.4）：订阅设置真相源，切换即时生效（不必重开浮窗）。
        panelFormJob = protocolPanelScope.launch {
            com.loyshowdown.core.data.SettingsDataStore
                .panelFormFlow(this@FloatingBallService)
                .collect { form ->
                    // a/b = 完整面板（五区/三页）；c = HUD（契约「悬浮助手C_HUD」）
                    val hud = form == "c"
                    battleOverlayWindow?.setPanelForm(if (hud) "a" else form)
                    hudController?.setHudEnabled(hud)
                    if (hud) {
                        // 切到 HUD：面板不 hide，改为「show + 压成不可见 1×1」
                        // （hide 会让 render() 早退，合并链不跑，HUD 拿不到数据）
                        battleOverlayWindow?.show()
                        battleOverlayWindow?.setHudSuppressed(true)
                        renderHud(lastMergedState)
                        // 球之后添加过，需抬到 HUD 之上（overlay 层序按添加顺序）
                        hudController?.raiseBallAbove(floatingBallView)
                    } else {
                        battleOverlayWindow?.setHudSuppressed(false)
                        hudController?.hide()
                    }
                }
        }
        // 截图失败 → 转发 MainActivity 到 Flutter 提示（避免「点悬浮球无反应」）；
        // 同时复位「识别中」浮窗（2026-08-27）：投影侧空帧/异常若不复位，
        // 与无障碍丢帧同样造成 loading 永久停留
        screenCaptureManager.onCaptureError = { msg ->
            hideLineupPanel()
            this@FloatingBallService.onCaptureError?.invoke(msg)
        }
        createNotificationChannel()
        startForegroundCompat()
        createFloatingBall()
        // HUD 节拍器**常驻**（2026-11-10 修正）：旧实现只在 panelForm==c 时启动 ⇒
        // 「自检标记文件」预览在 a/b 档下永远不画（模拟器/新装机验证直接空屏）。
        // tick 内部已有 enabled / selfTest 门控（renderHud/renderSelfTest 首行拦截），
        // 未启用时空转成本 = 两次布尔判断，可接受。
        startHudTicker()
        // 初始锁定态同步：已授权使用情况访问且当前非目标应用时，起始即置灰锁定
        updateBallLock(isBallLocked())
        // 自动记录轮询触发：一次截图 + 哨兵比对；仅自动模式生效（未授权时
        // CAPTURE_UNAVAILABLE 慢速重试，不触发授权弹窗打扰用户）。
        autoRecordPoller.onPollTick = {
            if (autoRecordEnabled && captureScreenAuto()) {
                AutoRecordPoller.TickResult.ENTERED
            } else {
                AutoRecordPoller.TickResult.CAPTURE_UNAVAILABLE
            }
        }
        startForegroundPolling()
        startProtocolSettleObserver()
        // ADR-265 D6：阶段 → 常驻通知正文（单一订阅；正文变化才 notify）。
        notificationJob = protocolPanelScope.launch {
            ProtocolSessionPhase.state
                .map { phaseNotificationText(it) }
                .distinctUntilChanged()
                .collect { refreshNotification(it) }
        }
        // ADR-298 批1：注册服务引用——协议 collector（进程级）经此直调窗口层，
        // 不再依赖 Activity 绑定（Activity 销毁不中断战斗会话）。
        com.loyshowdown.app.overlay.BattleSessionState.onServiceCreated(this)
        // 2026-11-27 用户拍板：协议确认即自动展开（不再要求点球入场）。
        startProtocolAutoEnterObserver()
        // 2026-11-27 用户要求「让问题自己暴露」：黑匣子语义不变量巡检。
        startBlackBoxObserver()
        onStatusChanged?.invoke("running")
    }

    /**
     * 自动开局（ADR-214 的**服务侧单一实现**，2026-11-27 补齐）。
     *
     * 背景：旧实现 `MainActivity.scheduleAutoEnterStarter` 依赖 Activity 注册
     * [com.loyshowdown.app.overlay.BattleSessionState.Host]；薄壳 WebShellActivity 没有
     * Host ⇒ 发布版自动开局完全失效（2026-11-27 真机实测：整局 32 回合无面板，
     * 点球只提示「本局已结束」）。故把触发点下沉到服务，不依赖 Activity 存活。
     *
     * 判据（用户 2026-11-27 口径「用协议确认是否应该弹」）：**只认阶段机的 STARTER**——
     * 本局首个 `0x3bc` 首发帧（协议事实），不引入视觉/启发式；补足
     * [AUTO_ENTER_MIN_INTERVAL_MS] 后重读阶段（可能已进 BATTLE/结算）再走
     * [enterStarterAndShowPanel]（与点球同一实现，尊重「用户已收起本局面板」与
     * [AutoStartUi] 手动开局偏好）。
     */
    private fun startProtocolAutoEnterObserver() {
        autoEnterJob = protocolPanelScope.launch {
            ProtocolSessionPhase.state.collect { snap ->
                if (snap.phase != ProtocolSessionState.STARTER || snap.userEntered) {
                    autoEnterDelayJob?.cancel()
                    autoEnterDelayJob = null
                    return@collect
                }
                if (!AutoStartUi.isEnabled(this@FloatingBallService)) return@collect
                if (autoEnterDelayJob?.isActive == true) return@collect
                val elapsed = (System.currentTimeMillis() - snap.starterUsec / 1000L)
                    .coerceAtLeast(0L)
                val waitMs = (AUTO_ENTER_MIN_INTERVAL_MS - elapsed).coerceAtLeast(0L)
                val epoch = snap.epoch
                autoEnterDelayJob = protocolPanelScope.launch {
                    if (waitMs > 0) kotlinx.coroutines.delay(waitMs)
                    val now = ProtocolSessionPhase.state.value
                    if (now.phase != ProtocolSessionState.STARTER || now.userEntered ||
                        now.epoch != epoch
                    ) {
                        return@launch
                    }
                    val opened = enterStarterAndShowPanel(
                        reason = "自动开局",
                        userInitiated = false,
                    )
                    android.util.Log.i(
                        "LoyFloating",
                        "自动开局：epoch=$epoch 首发面板=" +
                            if (opened) "已发起" else "未发起（窗口期已过/已收起）",
                    )
                }
            }
        }
    }

    override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
        // ADR-265 D6：通知动作「关闭助手」——与球长按菜单同一条收尾（App 在后台也可达）。
        if (intent?.action == ACTION_STOP_ASSISTANT) {
            android.util.Log.i("LoyFloating", "通知动作：关闭助手")
            closeAssistantFromBall()
            return START_NOT_STICKY
        }
        // ADR-235 AD-7：系统 START_STICKY 重启（intent=null）与用户意图不符 → 自退。
        // startForeground 已在 onCreate 完成（规避 5s ANR）；球/浮窗随 onDestroy 回收，
        // 重启瞬间可能闪现一帧，属可接受尾部场景。用户显式启动（intent 非空）不受影响。
        if (intent == null && !com.loyshowdown.app.data.AssistantPowerStore.isEnabled(this)) {
            android.util.Log.i("LoyFloating", "START_STICKY 重启但用户意图为关 → 自停（ADR-235）")
            stopSelf()
            return START_NOT_STICKY
        }
        // 读取战斗预选数据（2026-08-26 · 悬浮对战链路串联）：
        // 从「开始对局」按钮的 startWithBattleData 传入的 Intent extras 中提取战斗上下文，
        // 供识别完成后增强 LineupSelectionPanel 载荷（预选队伍匹配 + 首发高亮）。
        intent?.extras?.let { extras ->
            if (extras.containsKey(EXTRA_TEAM_ID)) {
                pendingBattleContext = Bundle(extras)
                android.util.Log.i("LoyFloating", "onStartCommand: 收到战斗预选数据 teamId=${extras.getString(EXTRA_TEAM_ID)}")
            }
        }
        return START_STICKY
    }

    /**
     * **开发者模式 · 采集期隐藏/恢复全部悬浮 UI**（仅 `harvest` 构建的 `HarvestReceiver` 调用）。
     *
     * 为什么必须隐藏：HUD 胶囊 / 面板分区 / 阵容面板这些窗口只有 `NOT_TOUCH_MODAL`、
     * **没有** `NOT_TOUCHABLE`——落在它们范围内的注入点击会被 app 吃掉，传不到游戏；
     * 自检标定层虽不可点，也会盖住顶部页签视觉。切 A/B 形态只是换一套窗口，同样遮挡。
     *
     * 边界：**只隐藏 UI，不停采集**——`ProtocolCaptureVpnService` 是独立服务，VPN/解密/录制
     * 不受影响。恢复时只重建悬浮球；面板/HUD 随下一帧协议状态自然回来。
     */
    fun setHarvestHudHidden(hidden: Boolean) {
        harvestUiHidden = hidden
        if (hidden) {
            android.util.Log.i("LoyFloating", "harvest: hudController=${hudController != null}")
            runCatching { hideBattleOverlay() }
            // hide() 只清一次窗口；必须同时把 enabled 置 false，否则 render() 每拍都会重建
            runCatching { hudController?.setHudEnabled(false) }
            runCatching { hudController?.hide() }
            runCatching { hideLineupPanel() }
            runCatching { setDebugOverlayEnabled(false) }
            runCatching { removeFloatingBall() }
            runCatching { removeBriefNote() }
            android.util.Log.i(
                "LoyFloating",
                "harvest: 悬浮 UI 已隐藏（采集继续）剩余窗口=${hudController?.rects()?.size ?: -1}",
            )
        } else {
            runCatching { if (floatingBallView == null) createFloatingBall() }
            // 恢复 HUD 开关：仅当面板形态仍是 C（HUD）时才重新启用
            runCatching {
                if (battleOverlayWindow?.currentPanelForm() == "c") {
                    hudController?.setHudEnabled(true)
                }
            }
            android.util.Log.i("LoyFloating", "harvest: 悬浮球已恢复")
        }
    }

    override fun onDestroy() {
        instance = null
        setDebugOverlayEnabled(false) // 清理 debug overlay
        hideEndBattleConfirm() // 清理结束对局确认弹窗
        stopProtocolPanelObserver() // 协议面板观察者随服务销毁取消
        notificationJob?.cancel() // 通知观察者同生命周期（ADR-265 D6）
        notificationJob = null
        autoEnterJob?.cancel() // 自动开局观察者同生命周期（2026-11-27 服务侧实现）
        autoEnterJob = null
        autoEnterDelayJob?.cancel()
        autoEnterDelayJob = null
        blackBoxJob?.cancel()
        blackBoxJob = null
        protocolSettleJob?.cancel() // SETTLE 收场观察者同生命周期
        removeFloatingBall()
        removeBriefNote()
        lineupPanel?.hide()
        lineupPanel = null
        // 悬浮窗窗口：隐藏并释放（ComposeView 渲染）
        battleOverlayWindow?.hide()
        battleOverlayWindow = null
        screenCaptureManager.release()
        stopForegroundPolling()
        cancelA11yFallbackTimeout()
        stopAutoRecordInternal()
        sentinelExecutor.shutdownNow()
        // ADR-298 批1：用户关球 = 会话终止——取消进程级会话作用域并清零会话状态。
        com.loyshowdown.app.overlay.BattleSessionState.onServiceDestroyed()
        onStatusChanged?.invoke("stopped")
        super.onDestroy()
    }

    // ── 公开 API（供 MainActivity 调用）──────────────────────────

    /**
     * 取出并清除待消费的战斗预选数据（2026-08-26 · 悬浮对战链路串联）。
     *
     * 一次性消费语义只保留给**真正的下游终局消费者**（谁先手确认后重建敌方阵容）。
     * 首发【面板载荷注入】请改用 [peekPendingBattleContext]——此前两处各自 consume，
     * 先触发方拿走数据导致另一路恒 null（双消费隐患，2026-08-27 修复）。
     *
     * @return 战斗预选 Bundle，若无预选数据则返回 null。
     */
    fun consumePendingBattleContext(): Bundle? {
        val ctx = pendingBattleContext
        pendingBattleContext = null
        return ctx
    }

    /** 读取但不清除预选数据（首发面板载荷注入用，防双消费）。 */
    fun peekPendingBattleContext(): Bundle? = pendingBattleContext

    /**
     * 显示首发选择浮窗（系统级 Overlay）。
     * [payload] 为双方阵容 JSON（结构见实施规范 §3.3）。
     */
    /**
     * 黑匣子：语义不变量巡检（2026-11-27 用户要求「让问题自己暴露，不要全人工目测」）。
     *
     * 只抓**不闪退、但用户可感知**的静默故障——这类问题 logcat 里往往只有正常日志：
     * - PANEL_MISSING：`phase=BATTLE` 且已入场，但战斗面板 10s 未显示；
     * - STARTER_STUCK：`phase=STARTER` 持续 180s 且 `battleUsec=0`（协议没收到战斗帧，
     *   面板永远出不来——2026-11-27 真机「进对局无面板」即此类）。
     *
     * 出口：① `AssistantLog.event("blackbox", …)` 落 assistant.log（随一键日志包上传）；
     * ② `DiagnosticReportRepository.report` 上行诊断（ADR-199 链路：5 分钟指纹去重 +
     * 敏感键脱敏；无登录态时进 spool 等登录）。同一 epoch 每条规则只报一次。
     */
    private fun startBlackBoxObserver() {
        blackBoxJob = protocolPanelScope.launch {
            while (true) {
                kotlinx.coroutines.delay(5_000)
                runCatching { blackBoxTick() }
                    .onFailure { android.util.Log.w("LoyFloating", "[blackbox] tick 失败: ${it.message}") }
            }
        }
    }

    private fun blackBoxTick() {
        val snapshot = ProtocolSessionPhase.state.value
        val panelShown = battleOverlayWindow?.isShown == true
        val nowMs = System.currentTimeMillis()
        when (snapshot.phase) {
            ProtocolSessionState.BATTLE -> {
                if (!snapshot.userEntered || panelShown) return
                if (blackBoxPanelMissingEpoch == snapshot.epoch) return
                val elapsed = if (snapshot.battleUsec > 0L) {
                    nowMs - snapshot.battleUsec / 1000L
                } else {
                    0L
                }
                if (elapsed >= 10_000L) {
                    blackBoxPanelMissingEpoch = snapshot.epoch
                    reportBlackBox(
                        event = "assistant_panel_missing",
                        summary = "phase=BATTLE 且已入场，但战斗面板 10s 未显示（epoch=" +
                            "${snapshot.epoch}）",
                        context = blackBoxContext(snapshot, panelShown),
                    )
                }
            }
            ProtocolSessionState.STARTER -> {
                if (blackBoxStarterStuckEpoch == snapshot.epoch) return
                if (snapshot.starterUsec <= 0L || snapshot.battleUsec != 0L) return
                val elapsed = nowMs - snapshot.starterUsec / 1000L
                if (elapsed >= 180_000L) {
                    blackBoxStarterStuckEpoch = snapshot.epoch
                    reportBlackBox(
                        event = "assistant_starter_stuck",
                        summary = "phase=STARTER 持续 180s 且无战斗帧（协议无 0x131a/0x1324，" +
                            "epoch=${snapshot.epoch}）",
                        context = blackBoxContext(snapshot, panelShown),
                    )
                }
            }
            else -> Unit
        }
    }

    private fun blackBoxContext(
        snapshot: ProtocolSessionPhase.Snapshot,
        panelShown: Boolean,
    ): Map<String, Any?> = mapOf(
        "phase" to snapshot.phase.name,
        "epoch" to snapshot.epoch,
        "userEntered" to snapshot.userEntered,
        "panelShown" to panelShown,
        "starterUsec" to snapshot.starterUsec,
        "battleUsec" to snapshot.battleUsec,
        "settleUsec" to snapshot.settleUsec,
        "vpnRunning" to ProtocolCaptureProbe.state.value.running,
        "appVersion" to com.loyshowdown.app.BuildConfig.VERSION_NAME,
    )

    private fun reportBlackBox(
        event: String,
        summary: String,
        context: Map<String, Any?>,
    ) {
        android.util.Log.w("LoyFloating", "[blackbox] $event: $summary ctx=$context")
        com.loyshowdown.app.capture.AssistantLog.event("blackbox", "$event: $summary $context")
        runCatching {
            val repo = dagger.hilt.android.EntryPointAccessors.fromApplication(
                this,
                com.loyshowdown.app.di.FloatingBallEntryPoint::class.java,
            ).diagnosticReportRepository()
            repo.report(event, "error", summary, context)
        }.onFailure {
            android.util.Log.w("LoyFloating", "[blackbox] 上报失败: ${it.message}")
        }
    }

    /**
     * 服务侧首发分析兜底（2026-11-27 · 薄壳确认按钮无消费者）。
     *
     * 链路背景：面板「确认」→ LineupSelectionPanel.onAnalyzeLineup → 服务 onAnalyzeLineup
     * 字段 → **只有 MainActivity 赋值**；薄壳不创建 MainActivity ⇒ 末端 null ⇒ 点击无反应。
     * 本方法用与 MainActivity 相同的 StarterAnalysisHelper.analyzeText 生成文案并回推
     * lead_analysis（面板切建议态）；起止与结果均打日志，作为该问题的验证判据。
     */
    private fun analyzeLeadPayloadInService(payload: String) {
        protocolPanelScope.launch {
            val startedAt = System.currentTimeMillis()
            val petRepo = runCatching {
                dagger.hilt.android.EntryPointAccessors.fromApplication(
                    this@FloatingBallService,
                    com.loyshowdown.app.di.FloatingBallEntryPoint::class.java,
                ).petRepository()
            }.getOrNull()
            val text = if (petRepo == null) {
                android.util.Log.w("LoyFloating", "服务侧首发分析：petRepository 未就绪")
                "分析暂不可用，请重试"
            } else {
                runCatching {
                    com.loyshowdown.feature.battleui.StarterAnalysisHelper
                        .analyzeText(petRepo, payload)
                }.onFailure {
                    android.util.Log.w("LoyFloating", "服务侧首发分析失败: ${it.message}")
                }.getOrDefault("分析暂不可用，请重试")
            }
            android.util.Log.i(
                "LoyFloating",
                "服务侧首发分析完成：${System.currentTimeMillis() - startedAt}ms " +
                    "text=${text.replace('\n', ' ').take(80)}",
            )
            showLineupPanel(
                org.json.JSONObject()
                    .put("state", "lead_analysis")
                    .put("analysisText", text)
                    .toString(),
            )
        }
    }

    fun showLineupPanel(payload: String) {
        lineupLoadingShown = false
        lineupPanel?.show(payload)
        // ADR-183 批1：面板在屏 = `starter → battle` 迁移的必要条件之一（Windows 同口径）。
        if (ProtocolCaptureProbe.state.value.running) {
            ProtocolSessionPhase.onPanelVisibility(true)
        }
    }

    /** 隐藏首发选择浮窗（幂等）；协议面板观察者随之停止。 */
    fun hideLineupPanel() {
        lineupLoadingShown = false
        stopProtocolPanelObserver()
        lineupPanel?.hide()
        protocolPanelEpochShown = -1L
        protocolPanelConfirmed = false
        protocolPanelHadCandidates = false
        if (ProtocolCaptureProbe.state.value.running) {
            // 面板收起后重算阶段：战斗帧早到、面板占着屏时，收起即进对局态（ADR-183 批1）。
            ProtocolSessionPhase.onPanelVisibility(false)
        }
    }

    /**
     * 终态兜底（2026-08-27）：仅当「识别中」loading 展示中才撤回。
     * 修复「点球后游戏不在首发选择画面时，识别正常完成但 loading 永久停留」——
     * 旧逻辑只有识别结果恰为 starter_select 才有面板更新，其余场景无人撤 loading。
     *
     * @return true = 本次调用实际撤回了 loading 浮窗（供调用方决定是否提示原因）。
     */
    fun hideLineupPanelIfLoading(): Boolean {
        if (!lineupLoadingShown) return false
        lineupLoadingShown = false
        lineupPanel?.hide()
        return true
    }

    /**
     * 设置目标应用包名（ADR-13，2026-08-09）。
     * 由 Flutter 在 TargetAppConfig 变更时调用，用于 UsageStatsManager 前台应用轮询对比。
     */
    fun setTargetPackage(packageName: String) {
        targetPackageName = packageName
        lastKnownForeground = null // 目标变更后旧判定失效，下次轮询重建
        android.util.Log.i("LoyFloating", "setTargetPackage=$packageName")
    }

    /**
     * 强制停止屏幕投影（2026-08-09 修复：停止浮窗时确保释放录屏权限）。
     *
     * 由 MainActivity 在停止服务/Activity 销毁时调用，确保 MediaProjection
     * 被正确释放，避免「权限被锁 → 新构建无法获取权限」的问题。
     */
    fun stopProjection() {
        screenCaptureManager.release()
        android.util.Log.i("LoyFloating", "stopProjection: 已释放 MediaProjection")
    }

    // ── 悬浮窗窗口（ComposeView 渲染，2026-08-23 架构一致性重做）────────

    /**
     * 显示战斗悬浮窗（游戏之上）。[state] 为可选初始状态镜像。
     * 窗口以 ComposeView 为根，故此处直接挂载窗口 + 渲染初始状态。
     */
    fun showBattleOverlay(state: OverlayState?) {
        // 采集期硬抑制（开发者模式）：面板一旦显示就会盖住游戏页签并吃掉注入点击，
        // 且协议状态每拍都会回调到这里 ⇒ 必须在入口拦住，不能只靠一次 hide。
        if (harvestUiHidden) return
        cancelIdleFreeze()
        if (state != null) lastOverlayState = state
        // 非游戏前台：仅缓存状态快照，不显示窗口（切出游戏隐藏浮窗，记录继续）。
        // 2026-10-23 修正 2：**只在无障碍窗口信号权威判「已离开」时抑制**。
        // 旧实现用 UsageStats 判定，本机型频繁假阴性（实机日志：对局中「非游戏前台」连续
        // 33 秒 ⇒ 战斗卡迟到 2~3 回合）；且无障碍服务未连上时根本拿不到窗口包。
        // 无权威信号 ⇒ 一律显示（fail-open）：宁可切出游戏后浮窗多留一会儿，也不能让
        // 对局中该显示的内容消失（用户实测「面板久了直接不显示、点球才知还在局中」）。
        if (overlaySuppressed) {
            val authoritative = ForegroundSignal.isTargetForeground(targetPackageName)
            if (authoritative == false) {
                android.util.Log.i(
                    "LoyFloating",
                    "showBattleOverlay: 窗口信号确认已离开游戏（窗口包=${ForegroundSignal.lastWindowPackage()}），仅缓存",
                )
                return
            }
            overlaySuppressed = false
        }
        // C 形态互斥（最小版，C9 完整状态机之前先按开关判定）：
        // HUD 模式**不能 hide 面板** —— `BattleOverlayWindow.render()` 首行是
        // `if (!isShown) return`，而协议真值合并（出战位/缺口/回合）在 render 内部，
        // hide 掉就等于合并链不跑、HUD 拿不到任何数据（实机 2026-11-09 零 render 实证）。
        // 故改为「show + 压成不可见 1×1」：合并照常跑，屏上不显示面板。
        val hudMode = hudController?.enabled == true
        battleOverlayWindow?.show()
        // panelFromHud=true 期间不压（用户从 HUD 点技能池要"抬面板看推断"）
        battleOverlayWindow?.setHudSuppressed(hudMode && !panelFromHud)
        if (state != null) {
            // render() 内部会合并探针 → 触发 onMergedState → 那里统一刷 HUD。
            battleOverlayWindow?.render(state)
        }
        android.util.Log.i(
            "LoyFloating",
            "showBattleOverlay: window isShown=${battleOverlayWindow?.isShown} " +
                "state=${state != null} hudMode=$hudMode lastState=${lastOverlayState != null}",
        )
    }

    /**
     * 目标游戏离开前台：隐藏战斗浮窗（2026-10-22 用户裁定：手机屏幕小，切出游戏应收起）。
     *
     * 注意与「对局中不因横幅自动隐藏」区分：本方法只在**离开前台**时调用；对局内横幅帧
     * 不再触发隐藏（见 MainActivity 门控）。记录管线不受影响，继续记录；回前台自动恢复。
     */
    fun onGameForegroundLeft() {
        overlaySuppressed = true
        hudController?.hide()
        battleOverlayWindow?.hide()
        android.util.Log.i("LoyFloating", "onGameForegroundLeft: 隐藏浮窗（切出游戏；记录继续）")
    }

    /**
     * 目标游戏回到前台：复位抑制，并用最近一次状态快照恢复浮窗显示。
     *
     * 无历史状态（尚无对局/状态）时不主动创建空窗口，交给识别管线检测到对局后再显示。
     */
    fun onGameForegroundDetected() {
        overlaySuppressed = false
        val state = lastOverlayState
        if (state != null) {
            showBattleOverlay(state)
        }
        android.util.Log.i("LoyFloating", "onGameForegroundDetected: 恢复浮窗显示（缓存状态=${state != null}）")
    }

    /**
     * 从 HUD 抬起完整面板（用户 2026-11-09：技能池选中 → 回到伤害推断作为补充）。
     *
     * 语义：HUD 与面板互斥 ⇒ 抬面板时把 HUD 整组撤下；面板收起时（[hideBattleOverlay]
     * 会复位本标志）下一次 [showBattleOverlay] 自动压回幕布并把 HUD 放回来。
     */
    private fun openPanelFromHud() {
        if (hudController?.enabled != true) return
        panelFromHud = true
        battleOverlayWindow?.setHudSuppressed(false)
        battleOverlayWindow?.applyMode(OverlayWindowMode.EXPANDED)
        hudController?.hide()
        android.util.Log.i("LoyFloating", "HUD → 抬起完整面板（看伤害推断）")
    }

    /** 隐藏战斗悬浮窗（窗口进入隐藏态）。 */
    fun hideBattleOverlay() {
        panelFromHud = false
        battleOverlayWindow?.hide()
        // 新一场对局：清空帧指纹，重新启用画面变化检测
        lastManualBattleFrameHash = null
        // 空闲冻结（阶段 5，评审 5）：窗口隐藏后启动 2min 定时器
        scheduleIdleFreeze()
        android.util.Log.i("LoyFloating", "hideBattleOverlay")
    }

    /**
     * 设置引擎活跃状态（2026-08-26 · 战斗引擎接入）。
     * true = 交互模式（面板展示技能选择/换人按钮）；false = 只读模式。
     */
    fun setEngineActive(active: Boolean) {
        battleOverlayWindow?.setEngineActive(active)
    }

    /**
     * 设置自动记录 UI 模式（实施规范 v1 §5.4，2026-08-26）。
     * 统一自动记录后恒为 true（2026-08-31）：浮窗隐藏操作按钮 + 展示记录状态指示。
     */
    fun setAutoMode(enabled: Boolean) {
        battleOverlayWindow?.setAutoMode(enabled)
    }

    /**
     * 更新 AI 推荐动作（2026-08-26 · 战斗引擎接入）。
     * 由 MainActivity 从 FloatingBattleEngineManager.aiRecommendation 透传。
     */
    /** 推断页模型回灌（装配层在 MainActivity 完成后调用）。 */
    fun renderInferenceModel(model: InferencePageModel?) {
        // ADR-258 D2（B38 · 2026-11-03）：协议出战位变化 ⇒ 焦点槽回弹到协议真值
        //（手动点选 = 临时视图）。修复「面板跟着手点走、不跟场上精灵」。
        runCatching {
            val probe = ProtocolCaptureProbe.state.value
            battleOverlayWindow?.snapInferenceFocusToProtocol(probe.myActiveSlot, probe.enemyActiveSlot)
        }
        battleOverlayWindow?.renderInference(model)
    }

    /** AI 军师页模型回灌（装配层在 MainActivity 完成后调用）。 */
    fun renderAdvisorPage(model: AdvisorPageModel?) {
        battleOverlayWindow?.renderAdvisorPage(model)
    }

    /** 速度线页模型回灌（装配层在 MainActivity 完成后调用）。 */
    fun renderSpeedPage(model: SpeedPageModel?) {
        battleOverlayWindow?.renderSpeedPage(model)
        lastSpeedPageModel = model
        // B2（ADR-351 P3）：速度行转递到装配点（复用引擎已算好的行，零重复计算）。
        com.loyshowdown.app.capture.PanelTruthExtras.setSpeedRows(
            ProtocolCaptureProbe.state.value.epoch,
            model?.rows?.map {
                com.loyshowdown.app.capture.PanelTruthExtras.SpeedRowIn(
                    enemyName = it.enemyName,
                    obsMin = it.enemyObsMin?.toDouble(),
                    obsMax = it.enemyObsMax?.toDouble(),
                    theoryMin = it.enemyTheoryMin.toDouble(),
                    theoryMax = it.enemyTheoryMax.toDouble(),
                )
            },
        )
        renderHud(lastMergedState)
    }

    /**
     * 引擎上下文 → 面板装配点转递（ADR-351 P3 Batch B；写方 = 本服务，装配只读）。
     *
     * B1 引擎出战下标/阵亡标记、B2 敌方出战名、B3 伤害行 + defenderHpMax——这些事实
     * 只在合并态（引擎镜像 + 协议合并）里可得，采集拍的 `PanelInput` 装配经
     * [com.loyshowdown.app.capture.PanelTruthExtras] 取用（epoch 闸防跨局残留）。
     */
    private fun publishEngineContextToPanelExtras(merged: OverlayState) {
        val enemyPet = merged.enemy.getOrNull((merged.protocolActiveEnemy ?: 0) - 1)
        val damageRows = buildList {
            enemyPet?.skills.orEmpty().filter { it.name.isNotBlank() }.forEach {
                add(
                    com.loyshowdown.app.capture.PanelTruthExtras.DamageRowIn(
                        name = it.name,
                        min = it.hpPercentMin,
                        max = it.hpPercentMax,
                    ),
                )
            }
            // 愿力冲击行与技能行同一伤害口径（HUD 技能池末行 / 详情共用）。
            enemyPet?.wishStrike?.takeIf { it.index >= 0 && it.name.isNotBlank() }?.let {
                add(
                    com.loyshowdown.app.capture.PanelTruthExtras.DamageRowIn(
                        name = it.name,
                        min = it.hpPercentMin,
                        max = it.hpPercentMax,
                    ),
                )
            }
        }
        // defenderHpMax = 我方协议出战位那具身体的 maxHp（R3-6 口径；0/未知 ⇒ null 退百分比）。
        val defenderHpMax = merged.my.getOrNull((merged.protocolActiveMy ?: 0) - 1)
            ?.maxHp?.takeIf { it in 1..999_999 }?.toLong()
        // epoch 取**探针**值（与装配拍同一真相源）：引擎镜像输入的 OverlayState 不携带
        // protocolEpoch（默认 0），拿合并态做闸会与探针 epoch 永久 mismatch ⇒ extras 全关。
        val probeEpoch = ProtocolCaptureProbe.state.value.epoch
        com.loyshowdown.app.capture.PanelTruthExtras.setEngineContext(
            epoch = probeEpoch,
            engineActiveMy = merged.myCurrentIdx,
            engineActiveEnemy = merged.enemyCurrentIdx,
            myFainted = merged.my.map { it.fainted },
            enemyFainted = merged.enemy.map { it.fainted },
            // B2 匹配键：敌方当前出战显示名（引擎侧名字体系，与速度行同名源）。
            enemyActiveName = enemyPet?.displayLabel?.takeIf { it.isNotBlank() },
            damageHpMaxRows = damageRows,
            defenderHpMax = defenderHpMax,
        )
        // B4（ADR-351 双源仲裁批）：广场配置 → 装配点（本帧 `enemyPossibleConfigs` 即
        // 旧 HUD 配置行同源数据；0-60 公式档 → 原始档映射在折算层 `PanelConfigFacts`，
        // 优先级仲裁在 Rust `panel_truth::arbitrate_config` 单点）。FFI 映射失败
        // （旧 .so 缺符号）⇒ runCatching 兜底为不写（该拍广场源缺席，不崩不留残值）。
        runCatching {
            com.loyshowdown.app.capture.PanelTruthExtras.setPlazaConfigs(
                probeEpoch,
                com.loyshowdown.app.capture.PanelConfigFacts.plazaRowsFrom(merged.enemyPossibleConfigs),
            )
        }.onFailure {
            android.util.Log.w("LoyFloating", "B4 广场配置折算失败: ${it.message}")
        }
    }

    /** HUD 刷新（单一入口；state 为 null 时按"无内容"处理）。 */
    private fun renderHud(state: OverlayState?) {
        if (harvestUiHidden) return
        // 面板合并态缺失时的兜底（实机 2026-11-10）：C 档下面板被压成 1×1 幕布，合并态由
        // `BattleOverlayWindow.render()` 内部的 `onMergedState` 回吐；这条链一旦没跑起来，
        // HUD 的输入恒为 null ⇒ 屏上一块都没有（日志只有 `skip: state_null`）。
        // 此时退回服务缓存的最近一次引擎/协议快照：缺的只是面板侧合并字段（出战位等），
        // HUD 会显式显示 `—`（L1-019），**好过整块消失**；且只在协议判定仍在 BATTLE 时生效，
        // 避免拿上一局的残影顶上来。
        val fallback = lastOverlayState?.takeIf {
            com.loyshowdown.app.capture.ProtocolSessionPhase.state.value.phase ==
                com.loyshowdown.app.capture.ProtocolSessionState.BATTLE
        }
        runCatching { hudController?.render(state ?: fallback, lastSpeedPageModel) }
            .onFailure { android.util.Log.w("LoyFloating", "HUD 渲染失败: ${it.message}") }
    }

    /** HUD 节拍刷新任务（见 [startHudTicker]）。 */
    private var hudTickJob: kotlinx.coroutines.Job? = null

    /** 上一拍是否自检模式（仅用于状态切换时打一条日志，防刷屏）。 */
    private var hudSelfTestActive = false

    /**
     * HUD 节拍刷新（**必须存在**）。
     *
     * 为什么不能只靠状态回调：`onMergedState` 只在「合并态变化」时触发，而
     * `protocolActiveMy/Enemy`、速度线、伤害区间可能**滞后到达**且不改变其余字段
     * （实机 2026-11-09：整局只触发一次 render，HUD 冻在 turn=1，块全是 `—`）。
     * 故按固定节拍用最近一次合并态重算一次；[HudController.render] 是幂等的
     * （upsert + 清多余窗口），重算不会闪。
     */
    private fun startHudTicker() {
        if (hudTickJob?.isActive == true) return
        hudTickJob = protocolPanelScope.launch {
            // while(true) + delay：delay 被取消时抛 CancellationException 自然退出，
            // 不需要 isActive 扩展（本文件未导入 kotlinx.coroutines.isActive）。
            while (true) {
                kotlinx.coroutines.delay(600)
                // 面板被「从 HUD 抬起」期间不画 HUD（否则 600ms 后 HUD 又爬回面板上：
                // 实机 2026-11-10 截图 = 面板与 HUD 同时占屏；面板收起由 hideBattleOverlay 复位）
                if (panelFromHud) {
                    if (hudController?.rects()?.isNotEmpty() == true) hudController?.hide()
                    continue
                }
                // 自检标记存在 ⇒ 用合成数据渲染（不连协议、不写库），用于不开局时核视觉
                val selfTest = hudController?.selfTestRequested == true
                if (selfTest != hudSelfTestActive) {
                    hudSelfTestActive = selfTest
                    android.util.Log.i("LoyHud", "self-test=${if (selfTest) "on" else "off"}")
                }
                if (selfTest) hudController?.renderSelfTest() else renderHud(lastMergedState)
            }
        }
        android.util.Log.i("LoyFloating", "HUD ticker 启动")
    }

    private fun stopHudTicker() {
        hudTickJob?.cancel()
        hudTickJob = null
    }

    /** C 形态 HUD 预览开关（设置页/调试入口调用；持久化在 hud_debug prefs）。 */
    fun setHudPreview(enabled: Boolean) {
        hudController?.setHudEnabled(enabled)
        if (enabled) renderHud(lastMergedState)
    }

    /** 当前 HUD 块矩形（验收/证据用）。 */
    fun hudRects(): Map<String, com.loyshowdown.app.overlay.hud.HudGeometry.Rect> =
        hudController?.rects().orEmpty()

    /** 推断页三场景回灌（同一技能重复请求以最新为准）。 */
    fun renderSkillVariants(skillKey: String, variants: SkillVariantsUi) {
        battleOverlayWindow?.renderVariants(skillKey, variants)
    }

    fun renderAiRecommendation(recommendation: FloatingBattleEngineManager.AiRecommendation?) {
        battleOverlayWindow?.renderAiRecommendation(recommendation)
    }

    /**
     * 更新军师五区块建议（M2 2-1 · ADR-044 D1）。
     * 由 MainActivity 从 FloatingBattleEngineManager.aiAdvice 透传。
     */
    fun renderAiAdvice(advice: com.loyshowdown.feature.battleui.AdviceUi?) {
        battleOverlayWindow?.renderAiAdvice(advice)
        // B8（ADR-351 P3）：军师行显示串下沉 Rust 单点成文——建议事实转递到装配点
        //（快照 advisorLine 消费；HUD 本地拼串副本已删）。
        com.loyshowdown.app.capture.PanelTruthExtras.setAdvisor(
            ProtocolCaptureProbe.state.value.epoch,
            advice?.myRecommendation?.bestAction?.takeIf { it.isNotBlank() },
            advice?.myRecommendation?.winRate,
        )
        // HUD 军师一行（C-B5）：无建议时 setAdvice(null) ⇒ 该块不渲染（不占位）
        runCatching { hudController?.setAdvice(advice) }
    }

    /**
     * 应用悬浮窗窗口模式（2026-08-09）。
     *
     * 实际实现效果（修复「右半屏不可点击」）：
     * - "collapsed"：窗口缩成右上角悬浮条（160×48dp），不再占满右半屏
     * - "inactive"：全尺寸但 FLAG_NOT_TOUCHABLE（触摸穿透到底层游戏）
     * - 其他（"expanded"）：40% 屏宽 × 全屏高、可交互（对局中面板正常点选）
     */
    fun applyOverlayMode(mode: String) {
        val m = when (mode) {
            "collapsed" -> OverlayWindowMode.COLLAPSED
            "inactive" -> OverlayWindowMode.INACTIVE
            else -> OverlayWindowMode.EXPANDED
        }
        battleOverlayWindow?.applyMode(m)
        android.util.Log.i("LoyFloating", "applyOverlayMode=$mode")
    }

    /**
     * 复位悬浮窗展开态（对局收尾专用，2026-09-17 · 对齐 Windows 关局收起）。
     *
     * 只在对局收尾出口调用，**不要**放进 [hideBattleOverlay]（逐帧高频调用）。
     */
    fun resetBattleOverlayTabs() {
        battleOverlayWindow?.resetExpandedTabs()
        android.util.Log.i("LoyFloating", "resetBattleOverlayTabs")
    }

    // ── 空闲冻结（阶段 5，评审 5）────────────────────────────

    /** 无对局闲置冻结定时器（窗口隐藏 2min 后 appIsPaused，停止渲染心跳）。 */
    private var idleFreezeTimer: android.os.Handler? = null
    private val idleFreezeRunnable = object : Runnable {
        override fun run() {
            // 窗口已隐藏且 2min 无对局 → 冻结悬浮窗引擎
            battleOverlayWindow?.takeIf { !it.isShown }?.let {
                android.util.Log.i("LoyFloating", "悬浮窗引擎空闲冻结")
            }
            idleFreezeTimer = null
        }
    }

    /** 调度空闲冻结（hide 后调用；show 时由 [showBattleOverlay] 取消）。 */
    private fun scheduleIdleFreeze() {
        idleFreezeTimer?.removeCallbacksAndMessages(null)
        val h = android.os.Handler(android.os.Looper.getMainLooper())
        idleFreezeTimer = h
        h.postDelayed(idleFreezeRunnable, IDLE_FREEZE_DELAY_MS)
    }

    /** 取消空闲冻结（show 时调用）。 */
    private fun cancelIdleFreeze() {
        idleFreezeTimer?.removeCallbacksAndMessages(null)
        idleFreezeTimer = null
    }

    /**
     * 设置 MediaProjection 授权结果，启动屏幕截取。
     *
     * 2026-10-26：常驻权限流程已改为「无障碍为唯一截图后端」，本方法保留为
     * 内部诊断/未来显式录制场景的入口，普通悬浮球点击不再调用。
     *
     * @return 截屏初始化是否成功
     */
    fun setProjectionResult(resultCode: Int, data: Intent): Boolean {
        android.util.Log.i("LoyFloating", "setProjectionResult: resultCode=$resultCode sdk=${Build.VERSION.SDK_INT}")
        // Android 14+：授权成功后将前台服务类型更新为 mediaProjection。
        // 缺失时 createVirtualDisplay 抛 SecurityException（"Media projections require
        // a foreground service of type mediaProjection"）→ 授权白费 → 再点又弹授权 → 无限循环。
        // 不能在 onCreate 就以此类型启动：mediaProjection 类型 FGS 要求先获得截屏授权。
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.UPSIDE_DOWN_CAKE) {
            try {
                androidx.core.app.ServiceCompat.startForeground(
                    this, NOTIFICATION_ID, buildNotification(),
                    android.content.pm.ServiceInfo.FOREGROUND_SERVICE_TYPE_MEDIA_PROJECTION
                )
                android.util.Log.i("LoyFloating", "setProjectionResult: 服务类型已更新为 mediaProjection")
            } catch (e: Exception) {
                android.util.Log.e("LoyFloating", "setProjectionResult: 更新服务类型失败 ${e.javaClass.simpleName}: ${e.message}", e)
            }
        }
        val ok = screenCaptureManager.startCapture(resultCode, data)
        android.util.Log.i("LoyFloating", "setProjectionResult: startCapture=$ok")
        return ok
    }

    /**
     * 截取当前屏幕（手动点击悬浮球入口）。
     *
     * 双后端策略（2026-08-27 ·「无障碍为主 + 投影兜底」）：
     * 1. 无障碍截屏服务已开启 → 直接截屏，**零弹窗**（根治 HyperOS 授权框反复
     *    弹出/消失、授权后再次索权的系统级顽疾）；
     * 2. 未开启无障碍 → 走 MediaProjection 投影：已授权直接截屏；未授权拉起授权。
     */
    fun captureScreen() {
        // ADR-437：画面识别关闭 = 纯协议模式——手动点球也不截图、不拉投影授权窗，
        // 只轻提示去设置开启（否则 a11y 被闸后仍会走投影分支重新点亮系统提示）。
        if (!VisionCapturePrefs.isEnabled(this)) {
            android.util.Log.i("LoyFloating", "captureScreen: 画面识别已关闭（纯协议模式），本帧跳过")
            showBriefNote("画面识别已关闭：到「设置 → 助手与权限」开启后再试")
            return
        }
        android.util.Log.i(
            "LoyFloating",
            "captureScreen: a11y=${AccessibilityCaptureService.isAvailable} projAuth=${screenCaptureManager.isAuthorized}"
        )
        // 2026-08-30：截图前强制收起「录制/分析」菜单——该菜单是独立 Overlay，
        // 若残留在屏幕上会被 MediaProjection/无障碍截屏连菜单一起截进识别图，
        // 覆盖左右标定区（左名字 0~22%、右名字 80~100%），首发识别永远读错。
        // ADR-103 批 A3：助手设置卡同风险，一并收起。
        hideRecordingMenu()
        hideAssistantSettings()
        // 2026-08-30：截图前关闭 DebugOverlay——它全屏绘制标定框 + 顶部/底部信息条文字
        // （「无新数据」/「my_pet_name」等），被截屏连文字一起截进识别图同样污染标定区，
        // 导致识别错误。识别需干净画面，调试框在截图时一并移除（用户可重新开启调试）。
        if (debugOverlayView != null) setDebugOverlayEnabled(false)
        // ADR-048 F-5：手动触发埋点（放在两条后端分支之前——用户的触发意图在分派前已成立，
        // 不该因「走无障碍还是投影」而少记一次）。
        trackScanTrigger(manual = true)
        if (tryAccessibilityBackend(manual = true)) return
        captureViaProjection(manual = true, allowAuthTrigger = true)
    }

    /**
     * 悬浮球点击动作——**按阶段分派**（ADR-183 批2 · G2/G3）。
     *
     * 实际实现效果：
     * - 球锁定（未授权使用情况且非前台目标应用）→ 轻提示「请在游戏中使用该功能」（非协议模式）；
     * - **协议模式**（探针运行）按 [ProtocolSessionPhase] 分派：
     *   `STARTER` = 开/刷新首发面板（先登记用户入场；战斗帧已到则直接进对局态、不开面板）；
     *   `BATTLE` = 结束对局确认（**唯一出口**）；`SETTLE`/`IDLE` = 轻提示，不建会话；
     *   视觉管线只做「静默补形态」——不再产生识别中/识别失败/战场识别完成等反馈。
     * - 非协议模式（未开探针）：沿用旧视觉链（对局中再次点击弹结束确认）。
     *
     * 为什么不再用 `inBattleHint` 提前判定：它把 `starter_select` 也算「对局中」，
     * 旧实现导致「首发界面第二次点球」直接弹「结束对局」（用户 2026-10-23 实机症状）。
     */
    // ── ADR-297 P2：长按对讲机式语音采集 ──────────────────────────────────────

    /** 录音器（仅按压期间持有；松手立即释放）。 */
    private var noteRecorder: android.media.MediaRecorder? = null

    /** 当前录音落盘文件。 */
    private var noteFile: java.io.File? = null

    /** 本次按压开始时刻（用于 <500ms 最短时长保护）。 */
    private var noteStartedAtMs: Long = 0L

    /** 录制中指示所改样式的球视图（松手恢复）。 */
    private var noteBallView: android.view.View? = null

    /** 录制中秒数计时的 Handler（单一实例：postDelayed / removeCallbacks 必须同源）。 */
    private val noteTickHandler = android.os.Handler(android.os.Looper.getMainLooper())

    /** 当前秒数计时任务（松手时按引用取消）。 */
    private var noteTickRunnable: Runnable? = null

    /**
     * 当前决策点（**由 app 层每回合写入**，球服务不自造）。
     *
     * `-1` = 未知（未进对局 / 协议回合不可读）⇒ 元数据里**不写 turn**，
     * 赛后按 `started_at_ms` 与快照 `ts_usec` 时间窗对齐，不拿占位值糊（L1-019）。
     */
    @Volatile
    var currentProtocolTurn: Int = -1

    /** 当前对局会话 id（app 层写入；null ⇒ 不写）。 */
    @Volatile
    var currentSessionId: String? = null

    /** 语音理由落盘目录（决策侧语料，**只写不读**，不进本局决策链，ADR-297 G9）。 */
    private fun noteDir(): java.io.File =
        java.io.File(filesDir, "decision_notes").apply { mkdirs() }

    /**
     * 开始采集（长按触发）。
     *
     * 为什么要判权限/降级：麦克风被系统或用户拒绝时**必须静默放弃并如实提示**，
     * 不能假装在录（L1-019 禁止静默近似）。
     */
    private fun startNoteCapture(ballView: android.view.View) {
        if (noteRecorder != null) return
        if (checkSelfPermission(android.Manifest.permission.RECORD_AUDIO) !=
            android.content.pm.PackageManager.PERMISSION_GRANTED
        ) {
            showBriefNote("未授权麦克风，无法记录理由")
            return
        }
        val file = java.io.File(noteDir(), "note_${System.currentTimeMillis()}.m4a")
        val rec = if (android.os.Build.VERSION.SDK_INT >= android.os.Build.VERSION_CODES.S) {
            android.media.MediaRecorder(this)
        } else {
            @Suppress("DEPRECATION")
            android.media.MediaRecorder()
        }
        try {
            rec.apply {
                setAudioSource(android.media.MediaRecorder.AudioSource.MIC)
                setOutputFormat(android.media.MediaRecorder.OutputFormat.MPEG_4)
                setAudioEncoder(android.media.MediaRecorder.AudioEncoder.AAC)
                setAudioSamplingRate(16000)
                setAudioChannels(1)
                setAudioEncodingBitRate(32000)
                setOutputFile(file.absolutePath)
                prepare()
                start()
            }
        } catch (e: Exception) {
            // 麦克风被占用（游戏语音等）时 prepare/start 会抛：显式告知，不静默
            runCatching { rec.release() }
            file.delete()
            android.util.Log.w(NOTE_TAG, "语音理由采集启动失败: ${e.javaClass.simpleName} ${e.message}")
            showBriefNote("麦克风被占用，本次未记录")
            return
        }
        noteRecorder = rec
        noteFile = file
        noteStartedAtMs = System.currentTimeMillis()
        noteBallView = ballView
        // 样式变化即状态指示（Level-1：只回答「现在在录吗」，不构成引导）
        ballView.alpha = 0.55f
        // 秒数计时：提示条常驻并在原位刷新文本，**不重复 addView**（避免每秒闪一次）
        showBriefNote("● 录制中 0s", 120_000)
        val tick = object : Runnable {
            private var sec = 0
            override fun run() {
                sec++
                briefNoteView?.text = "● 录制中 ${sec}s"
                noteTickHandler.postDelayed(this, 1000)
            }
        }
        noteTickRunnable = tick
        noteTickHandler.postDelayed(tick, 1000)
    }

    /**
     * 结束采集（松手触发）。
     *
     * <500ms 的按压直接丢弃：`MediaRecorder.stop()` 对极短录音会抛异常，落下的
     * 是坏文件——宁可丢一次，不让半截素材入库（ADR-297 P2 工程约束）。
     */
    private fun stopNoteCapture() {
        val rec = noteRecorder ?: return
        val file = noteFile
        val duration = System.currentTimeMillis() - noteStartedAtMs
        noteRecorder = null
        noteFile = null
        // 秒数计时先停：松手后不得再刷新提示条文本
        noteTickRunnable?.let { noteTickHandler.removeCallbacks(it) }
        noteTickRunnable = null
        noteBallView?.alpha = 1f
        noteBallView = null
        try {
            rec.stop()
        } catch (e: RuntimeException) {
            android.util.Log.w(NOTE_TAG, "语音理由 stop 异常（多半是录制过短）: ${e.message}")
        } finally {
            runCatching { rec.release() }
        }
        if (duration < NOTE_MIN_DURATION_MS) {
            file?.delete()
            showBriefNote("太短了，按住多说一会儿", 1800)
            return
        }
        val size = file?.length() ?: 0L
        writeNoteMeta(file, noteStartedAtMs, duration, size)
        android.util.Log.i(NOTE_TAG, "语音理由已记录: ${file?.name} ${size}B ${duration}ms")
        showBriefNote("已记录 ${duration / 1000.0}s", 1200)
    }

    /**
     * 写旁路元数据（与音频同名 `.json`）。
     *
     * 只记**客观可观测**的东西：落盘时刻、时长、字节数、来源。**不写 turn**——球服务
     * 拿不到协议回合号，硬填 -1 就是把未知伪装成已知（L1-019）；回合绑定由 app 层用
     * 时间窗对齐决策快照的 `ts_usec` 完成。
     */
    private fun writeNoteMeta(file: java.io.File?, startedAtMs: Long, durationMs: Long, bytes: Long) {
        if (file == null) return
        try {
            val meta = org.json.JSONObject().apply {
                put("schema", "decision_note/v1")
                put("audio_file", file.name)
                put("started_at_ms", startedAtMs)
                put("duration_ms", durationMs)
                put("bytes", bytes)
                put("source", "voice")
                // 决策点绑定：只有 app 层明确给到当前决策点时才写；拿不到就整键省略
                currentSessionId?.let { put("session_id", it) }
                if (currentProtocolTurn >= 0) put("turn", currentProtocolTurn)
                // 转写延后（端侧闲时），此处只留占位键说明"尚未转写"，不是空值兜底
                put("transcript_state", "pending")
            }
            java.io.File(file.parentFile, file.nameWithoutExtension + ".json")
                .writeText(meta.toString())
        } catch (e: Exception) {
            android.util.Log.w(NOTE_TAG, "语音理由元数据写入失败: ${e.message}")
        }
    }

    private fun onBallClick() {
        if (isBallLocked()) {
            showBriefNote("请在游戏中使用该功能")
            return
        }
        if (ProtocolCaptureProbe.state.value.running) {
            dispatchProtocolBallClick()
            return
        }
        if (inBattleHint || battleOverlayWindow?.isShown == true) {
            showEndBattleConfirm()
            return
        }
        captureScreen()
    }

    /** 协议模式的点球分派（阶段门控见 [ProtocolSessionPhase]）。 */
    private fun dispatchProtocolBallClick() {
        when (ProtocolSessionPhase.phase()) {
            ProtocolSessionState.BATTLE -> {
                // 对局态点球（2026-10-24 补**未入场分支**）：
                // - 已入场（首发界面点过球）：结束确认（每局唯一出口）；
                // - **未入场**（错过首发窗口直接开打）：旧实现直接弹「结束对局确认」⇒ 用户
                //   永远看不到战斗面板，只能结束重开（实机「点球就让我结束对局」死路）。
                //   现在先登记入场并立即拉起战斗面板（引擎已由协议数据自动启动）。
                if (!ProtocolSessionPhase.state.value.userEntered) {
                    ProtocolSessionPhase.onUserEntered()
                    showBattleOverlay(null)
                    showBriefNote("已进入对局，战斗面板已显示")
                    return
                }
                showEndBattleConfirm()
            }
            ProtocolSessionState.SETTLE -> {
                showBriefNote("本局已结束，等待下一局首发")
            }
            ProtocolSessionState.IDLE -> {
                // 根因分级提示（按可能性排序，直接给可操作动作，不误导）。
                // 文案唯一源 = ProtocolCaptureHints（设置页/面板同源，避免三处漂移）。
                val probe = ProtocolCaptureProbe.state.value
                val hint = ProtocolCaptureHints.shortMessage(
                    stalled = probe.captureStalled,
                    predatesProbe = probe.connectionsPredateProbe,
                    noTraffic = probe.noTraffic,
                    protocolSilent = probe.protocolSilent,
                    protocolSilentSeconds = probe.protocolSilentSeconds,
                    error = probe.error,
                    networkChanged = probe.networkChanged,
                )
                showBriefNote(hint ?: "未进入对局（等待 0x3bc 首发帧）")
            }
            ProtocolSessionState.STARTER -> {
                // 点球 = 用户显式要面板（CORR-UI-007）：可覆盖本局「已收起」标记。
                enterStarterAndShowPanel(reason = "点球", userInitiated = true)
            }
        }
    }

    /**
     * 入场并打开首发面板（**唯一实现**；点球与 ADR-214 自动开局共用）。
     *
     * @param reason 触发来源（`点球` / `自动开局`），进阶段机日志。
     * @param userInitiated `true` = 用户点球（明确要面板 ⇒ 清除本局「已收起」标记）；
     *   `false` = 自动开局（**尊重用户收起**：本局已收起/已确认 ⇒ 不动，避免「关了又弹」）。
     * @return 是否实际发起了一次面板渲染。
     */
    fun enterStarterAndShowPanel(reason: String, userInitiated: Boolean): Boolean {
        if (ProtocolSessionPhase.phase() != ProtocolSessionState.STARTER) return false
        val epoch = ProtocolSessionPhase.state.value.epoch
        if (!userInitiated && protocolPanelDismissedEpoch == epoch) {
            android.util.Log.i("LoyFloating", "${reason}：本局面板已被用户收起（epoch=$epoch）⇒ 不再自动打开")
            return false
        }
        // 先登记入场（战斗帧若已到则即刻进 BATTLE），STARTER 才开面板。
        val enteredBattle = ProtocolSessionPhase.onUserEntered(reason)
        if (enteredBattle) {
            if (userInitiated) showBriefNote("对局已开始，首发窗口已过")
            return false
        }
        // 用户主动点球 = 明确要面板 ⇒ 清除本局「已收起」标记。
        if (userInitiated) protocolPanelDismissedEpoch = -1L
        protocolPanelWanted = true
        startProtocolPanelObserver()
        // **立即尝试一次**（2026-10-24 提速）：数据通常早已到齐（STARTER 态由 0x3bc
        // 触发），旧实现只挂 900ms 兜底 ⇒ 每次点球白等近 1 秒。900ms 保留为
        // 「数据还没到时」的重试，不再作为唯一入口。
        if (maybeShowProtocolPanel()) {
            protocolPanelFallback.removeCallbacksAndMessages(null)
        } else {
            protocolPanelFallback.removeCallbacksAndMessages(null)
            protocolPanelFallback.postDelayed({
                if (protocolPanelWanted) maybeShowProtocolPanel()
            }, 900L)
        }
        // 视觉抓帧只作「形态补充」：**已授权才抓**；未授权不请求授权（对局中反复弹
        // 系统授权窗会打断操作，2026-10-23 用户口径「没权限就用引擎，别一直弹」）。
        if (isCaptureAuthorized) {
            captureScreen()
        } else {
            notifyVisualUnavailableOnce()
        }
        return true
    }

    /**
     * 视觉未授权的**一次性**提示（用户口径 2026-10-23：提示一下即可，绝不反复弹授权）。
     */
    private var visualUnavailableNoted = false
    private var visualUnavailableAtMs = 0L

    private fun notifyVisualUnavailableOnce() {
        val now = System.currentTimeMillis()
        if (visualUnavailableNoted && now - visualUnavailableAtMs < 10 * 60_000L) return
        visualUnavailableNoted = true
        visualUnavailableAtMs = now
        showBriefNote("未开启截屏权限：仅用协议实时数据（不影响回合/血量/技能/军师）")
    }

    /** 协议面板待开标记（点球置位；面板成功开后清除，但观察者继续刷新内容）。 */
    private var protocolPanelWanted = false

    /** 协议面板内容签名（防止同内容重复 show）。 */
    private var lastProtocolPanelSignature: String? = null

    /** 已渲染首发面板的纪元（同纪要在屏不重渲染；收起/新局清 -1）。 */
    private var protocolPanelEpochShown: Long = -1L

    /** 用户是否已确认过本局面板（确认后禁止任何重渲染，保护手动选择）。 */
    private var protocolPanelConfirmed: Boolean = false

    /** 当前面板是否为「带候选队伍」版本（候选后到时允许补渲染一次）。 */
    private var protocolPanelHadCandidates: Boolean = false

    /**
     * 渲染该版面板时「敌方是否被标不可见」（ADR-255 D7）。
     *
     * `0x1316` 开局会多帧下发、敌方逐步揭示（`ProtocolCaptureVpnService` 已注明首帧数量不可
     * 下结论）。旧实现的 `enemyHidden` 用首帧数算一次且**面板在屏即不再重推** ⇒ 协议已给全
     * 名单仍勾着「敌方不可见」。记下渲染时的判定，名单补齐后允许补渲染一次（与候选刷新同机制）。
     */
    private var protocolPanelEnemyHiddenAtRender: Boolean = false

    /**
     * 用户本局**已收起/确认**面板的纪元。置位后同一纪元不再自动重开
     * （2026-10-25 实机：确认后面板 onHidden → 观察者停 → 点球又启动观察者 →
     * 任何协议刷新又把面板拉起来 ⇒ 三次确认/三次重启引擎，用户感知「面板特别慢」）。
     */
    private var protocolPanelDismissedEpoch: Long = -1L

    /** 协议面板观察者（把 `ProtocolCaptureProbe.state` 投影到面板：渐进揭示/身份层补物种）。 */
    private var protocolPanelJob: kotlinx.coroutines.Job? = null
    /** 常驻通知正文缓存（只在变化时 notify，防 2s 级刷屏）。ADR-265 D6。 */
    private var notificationText: String = NOTIFICATION_TEXT_IDLE
    /** 阶段 → 通知正文观察者（服务生命周期内常驻）。 */
    private var notificationJob: kotlinx.coroutines.Job? = null
    /** 自动开局：阶段订阅（2026-11-27 服务侧单一实现，替代失效的 MainActivity Host 路径）。 */
    private var autoEnterJob: kotlinx.coroutines.Job? = null
    /** 自动开局：补足延迟 job（STARTER 出现即挂，满 [AUTO_ENTER_MIN_INTERVAL_MS] 后重读阶段）。 */
    private var autoEnterDelayJob: kotlinx.coroutines.Job? = null
    /** 黑匣子巡检 job（5s 一拍；只报静默语义故障，见 [startBlackBoxObserver]）。 */
    private var blackBoxJob: kotlinx.coroutines.Job? = null
    /** 黑匣子去重：同一规则同一 epoch 只报一次。 */
    private var blackBoxPanelMissingEpoch: Long = -1L
    private var blackBoxStarterStuckEpoch: Long = -1L
    private val protocolPanelScope = kotlinx.coroutines.CoroutineScope(
        kotlinx.coroutines.SupervisorJob() + kotlinx.coroutines.Dispatchers.Main,
    )

    /**
     * 协议面板「阵容代入」候选（teamMatches JSON；2026-10-24）。
     *
     * 为什么在 Service 里算：协议模式的首发面板由点球直接开（**先于引擎启动**），
     * 此时主窗的识别链没有 result ⇒ 载荷里从来没有 `teamMatches`，面板自然「没有阵容代入
     * 相关的 UI」。这里按名单名与本地队伍库做 6/6 精确匹配（Windows `tryAutoImportTeam`
     * 同口径：**不精确就不列出**，防误选错误阵容），算出后强刷面板。
     */
    private var protocolTeamMatchesJson: String = ""
    /** 已发起计算的纪元（`[]` 也是结论——同一纪元不再重算，防每拍打库）。 */
    private var protocolTeamMatchesComputedEpoch: Long = -1L

    private suspend fun buildProtocolTeamMatchesJson(
        probe: ProtocolCaptureProbe.State,
    ): String {
        val ep = EntryPointAccessors.fromApplication(applicationContext, FloatingBallEntryPoint::class.java)
        val petRepo = ep.petRepository()
        val teams = runCatching { ep.teamRepository().loadAllTeams() }.getOrDefault(emptyList())
        if (teams.isEmpty()) return "[]"
        val wanted = (probe.myLineup.split(' ').filter { it.isNotBlank() } +
            probe.creatureMy + probe.myRoster.map { it.name })
            .map { it.replace(Regex("[\\u200b-\\u200d\\ufeff\\s]"), "").trim() }
            .filter { it.isNotBlank() }
            .toSet()
        if (wanted.isEmpty()) return "[]"
        val rows = teams.mapNotNull { team ->
            val slots = runCatching {
                com.loyshowdown.core.data.model.TeamMatcher.resolveSlots(team, petRepo)
            }.getOrDefault(emptyList())
            if (slots.isEmpty()) return@mapNotNull null
            val names = slots.map { it.petName }.filter { it.isNotBlank() }
                .map { it.replace(Regex("[\\u200b-\\u200d\\ufeff\\s]"), "").trim() }
            val hit = names.count { it in wanted }
            // 只列 **≥5/6**（6/6 精确在前；5/6 = 某槽疑似昵称，供用户手动确认后代入）。
            // 4/6 及以下不列（用户明确反对「擅自代入错误阵容」）。
            if (names.size != 6 || hit < 5) return@mapNotNull null
            Triple(team, slots, hit)
        }.sortedByDescending { it.third }
        if (rows.isEmpty()) return "[]"
        val arr = org.json.JSONArray()
        rows.forEach { (team, slots, hit) ->
            arr.put(org.json.JSONObject().apply {
                put("teamId", team.id)
                put("teamName", team.name)
                put("matchCount", hit)
                put("totalRecognized", 6)
                put("confidence", if (hit >= 6) 1.0 else 0.85)
                put("confidenceDisplay", if (hit >= 6) "100%" else "5/6")
                put(
                    "resonanceMagicName",
                    team.resonanceMagicItemId?.let { item ->
                        runCatching {
                            com.loyshowdown.core.data.model.ResonanceMagics.byItemId(item)?.name
                        }.getOrNull()
                    }.orEmpty(),
                )
                put("slots", org.json.JSONArray().apply {
                    slots.forEach { slot ->
                        put(org.json.JSONObject().apply {
                            put("index", slot.index)
                            put("name", slot.petName)
                            put("form", slot.formName)
                            put("formId", slot.formId)
                            put("isRandom", slot.isRandom)
                            put("nature", slot.natureName)
                            put("ivs", org.json.JSONArray().also { a -> slot.ivs.forEach { a.put(it) } })
                            put("skills", org.json.JSONArray().also { a -> slot.skillNames.forEach { a.put(it) } })
                            put("bloodlineType", slot.bloodlineType.orEmpty())
                            put("bloodlineElement", slot.bloodlineElement.orEmpty())
                        })
                    }
                })
            })
        }
        return arr.toString()
    }

    /** 名单变化时后台重算候选；有变化 ⇒ 清签名并强刷（面板随协议名单逐帧刷新）。 */
    private fun ensureProtocolTeamMatches(probe: ProtocolCaptureProbe.State, epoch: Long) {
        if (protocolTeamMatchesComputedEpoch == epoch) return
        protocolTeamMatchesComputedEpoch = epoch
        protocolPanelScope.launch {
            val json = runCatching { buildProtocolTeamMatchesJson(probe) }.getOrDefault("[]")
            if (json != protocolTeamMatchesJson) {
                protocolTeamMatchesJson = json
                lastProtocolPanelSignature = null // 候选变化 ⇒ 允许重渲染
                maybeShowProtocolPanel()
                android.util.Log.i(
                    "LoyFloating",
                    "协议面板阵容候选：${if (json == "[]") "无 6/6 精确命中" else "已列出 ${org.json.JSONArray(json).length()} 支"}",
                )
            }
        }
    }

    /** 有数据就开/刷新协议面板；返回是否实际渲染。 */
    private fun maybeShowProtocolPanel(): Boolean {
        val probe = ProtocolCaptureProbe.state.value
        if (!probe.running) return false
        // ADR-183 批1：**阶段门控**——首发面板只在 STARTER 态可开。
        // 结算（SETTLE）/对局（BATTLE）/空闲（IDLE）一律不得因数据变化重开面板
        // （实机症状「对局结束又跳出首发面板」= 旧实现无阶段闸，0x132c 结算名单一变就重渲染）。
        val phase = ProtocolSessionPhase.state.value
        if (phase.phase != ProtocolSessionState.STARTER) return false
        // **本局面板已在屏 ⇒ 不重渲染**——但有两个例外（2026-10-25 实机修正）：
        // ① 用户还没确认（`protocolPanelConfirmed=false`）且**候选队伍刚算出来**
        //    （hasCandidates 由 false→true）：必须补渲染一次，否则「阵容候选」永远不出现
        //    （实机：00:35:36 面板先出、00:35:37 候选算好却被本守卫吞掉 ⇒ 用户看不到任何代入 UI）；
        // ② 用户已确认 ⇒ 一律不碰（保护其手动选择，20:21 实机教训）。
        if (protocolPanelDismissedEpoch == phase.epoch) {
            // 用户已收起/确认过本局面板 ⇒ 不再自动重开（点球再次请求时显式清除该标记）。
            protocolPanelWanted = false
            return false
        }
        val hasCandidates = protocolTeamMatchesJson.trim().let { it.isNotEmpty() && it != "[]" }
        if (protocolPanelEpochShown == phase.epoch && lineupPanel?.isShowing == true) {
            val needCandidateRefresh = !protocolPanelConfirmed &&
                hasCandidates && !protocolPanelHadCandidates
            // ③ ADR-255 D7：协议敌方名单补齐（≥5）⇒ 必须补渲染一次，否则「敌方不可见」
            //    停留在首帧判定（实机：协议已给全名单仍勾着）。与候选刷新同机制、同样受
            //    「用户已确认」保护约束。
            val needEnemyRevealRefresh = !protocolPanelConfirmed &&
                protocolPanelEnemyHiddenAtRender && !enemyHiddenByProtocol(probe)
            if (!needCandidateRefresh && !needEnemyRevealRefresh) {
                protocolPanelWanted = false
                return true
            }
            android.util.Log.i(
                "LoyFloating",
                "协议面板：${if (needEnemyRevealRefresh) "敌方名单补齐" else "候选队伍就绪"} ⇒ " +
                    "补渲染一次（用户未确认）",
            )
        }
        val hasData = probe.myLineup.isNotBlank() || probe.enemyLineup.isNotBlank() ||
            probe.myRoster.isNotEmpty() || probe.enemyRoster.isNotEmpty()
        if (!hasData) return false
        val signature = "${phase.epoch}|${probe.myLineup}|${probe.enemyLineup}|" +
            "${probe.myRoster.joinToString { "${it.slot}:${it.name}" }}|" +
            "${probe.enemyRoster.joinToString { "${it.slot}:${it.name}" }}|" +
            "tm=${protocolTeamMatchesJson.hashCode()}"
        if (signature == lastProtocolPanelSignature) {
            // 面板已在屏且内容未变：本次「点球刷新」请求已满足。必须清掉待开标记——
            // 否则标记一直挂着，等敌方渐进揭示那帧才弹「面板已按协议名单打开」的误报提示。
            protocolPanelWanted = false
            return true
        }
        // 阵容候选（后台算，算完强刷一次；本轮先用已有候选渲染，避免点球延迟）。
        ensureProtocolTeamMatches(probe, phase.epoch)
        lastProtocolPanelSignature = signature
        android.util.Log.i(
            "LoyFloating",
            "协议首发面板渲染: epoch=${phase.epoch} " +
                "my=${probe.myLineup.split(' ').count { it.isNotBlank() }} " +
                "enemy=${probe.enemyLineup.split(' ').count { it.isNotBlank() }}",
        )
        protocolPanelHadCandidates = hasCandidates
        protocolPanelEnemyHiddenAtRender = enemyHiddenByProtocol(probe)
        showLineupPanel(buildProtocolLineupPayload(probe))
        protocolPanelEpochShown = phase.epoch
        if (protocolPanelWanted) {
            protocolPanelWanted = false
            showBriefNote("首发面板已按协议名单打开")
        }
        return true
    }

    /** 启动协议面板观察者（幂等；面板隐藏/服务销毁时取消）。 */
    private fun startProtocolPanelObserver() {
        if (protocolPanelJob?.isActive == true) return
        protocolPanelJob = protocolPanelScope.launch {
            ProtocolCaptureProbe.state.collect {
                maybeShowProtocolPanel()
                maybeDismissLeadPanelForBattle(it)
                // 战斗卡内容仍由 MainActivity（持有 engineManager）推送；本服务只负责
                // 阶段兜底显示（见 startProtocolSettleObserver），这里不再重复 render。
            }
        }
    }

    /** 首发建议态已停留时长起点（ADR-255 D7；0 = 未开始计时）。 */
    private var leadPanelShownAtMs = 0L

    /**
     * 首发建议**保留到双方场上精灵呈现**，最多 [LEAD_PANEL_HOLD_MS]（ADR-255 D7；
     * 桌面 `OverlayRoot.tsx:2148-2153` 同口径：`canSwitch = battleStarted && (fieldPetsKnown || elapsed>=30s)`）。
     *
     * 为什么不动阶段机：`ProtocolSessionPhase` 的 `!panelOnScreen` 闸是 F-84 的既有语义
     * （面板开着不进对局态），改它会牵动「结算/重开面板」多条已验证路径。这里改成
     * **面板自己退场**（hide → 下一拍阶段机自然迁移到 BATTLE → 显示战斗面板），等价且不碰状态机。
     */
    private fun maybeDismissLeadPanelForBattle(probe: ProtocolCaptureProbe.State) {
        val panel = lineupPanel ?: return
        if (!panel.isShowing || !panel.isLeadStage) {
            leadPanelShownAtMs = 0L
            return
        }
        val phase = ProtocolSessionPhase.state.value
        if (phase.battleUsec <= 0L || !phase.userEntered) return
        val now = System.currentTimeMillis()
        if (leadPanelShownAtMs == 0L) leadPanelShownAtMs = now
        // 「双方场上精灵呈现」判据：我方出战位已定（0x1316/0x131a）+ 敌方名单已达（0x3bc）。
        // 协议缺该侧时用 30s 兜底，不无限占屏（L1-019：不猜，但也不无限等）。
        val myKnown = probe.myActiveSlot > 0
        val enemyKnown = probe.enemyLineup.split(' ').any { it.isNotBlank() }
        val elapsed = now - leadPanelShownAtMs
        if (myKnown && enemyKnown) {
            android.util.Log.i("LoyFloating", "首发建议：双方场上已呈现 ⇒ 让位战斗面板（${elapsed}ms）")
        } else if (elapsed >= LEAD_PANEL_HOLD_MS) {
            android.util.Log.i(
                "LoyFloating",
                "首发建议：等双方呈现超 ${LEAD_PANEL_HOLD_MS}ms（my=${myKnown}, enemy=${enemyKnown}）⇒ 兜底让位",
            )
        } else {
            return
        }
        leadPanelShownAtMs = 0L
        panel.hide()
        showBattleOverlay(null)
    }

    /** 协议兜底战斗卡（引擎尚未就绪；只保证窗口出现，不伪造引擎数据）。 */
    private fun protocolFallbackOverlayState(): OverlayState = OverlayState(
        scene = "battle_4skills",
        phase = "BATTLE",
        tier = "",
        confidence = 0.0,
        ready = false,
        startError = "引擎未就绪：正在用协议名单启动",
    )

    private fun stopProtocolPanelObserver() {
        protocolPanelJob?.cancel()
        protocolPanelJob = null
        protocolPanelWanted = false
        lastProtocolPanelSignature = null
    }

    /**
     * SETTLE 收场观察者（ADR-183 批1）：协议结算帧一到 ⇒ **窗口层统一走 hide 通道收场**。
     *
     * 实际实现效果：隐藏首发面板 + 战斗浮窗 + 复位浮窗分页；结算名单（12 头像形态真值）
     * 只留在 Rust 记录队列（`protocol_settle_roster_json`），**不呈现**（用户 2026-10-23 口径）。
     * 会话标记（`isAssistantActivated`）由 MainActivity 侧同为 SETTLE 的漏斗收尾——
     * 本服务只负责它自己拥有的两个窗口（面板 / 战斗浮窗）。
     */
    private fun startProtocolSettleObserver() {
        if (protocolSettleJob?.isActive == true) return
        protocolSettleJob = protocolPanelScope.launch {
            ProtocolSessionPhase.state.collect { snapshot ->
                // ── 新局边界（纪元推进）：上一局战斗卡必须收 ──
                // Windows `applyGameBoundaryCommon` 在 0x3bc 边界调 hideBattleOverlay 同口径——
                // 否则上一局的卡会在新局首发界面残留（F-30 类问题）。**首发面板不收**：
                // 确认时刻的 0x3bc 也会推进纪元，而它仍属同一个首发界面。
                if (snapshot.epoch != lastProtocolEpochSeen) {
                    val advanced = snapshot.epoch > lastProtocolEpochSeen
                    lastProtocolEpochSeen = snapshot.epoch
                    if (advanced) {
                        android.util.Log.i(
                            "LoyFloating",
                            "新局边界（0x3bc）⇒ 战斗卡收场（epoch=${snapshot.epoch}）",
                        )
                        // 2026-12-24 反馈引导批：上一局的「局末补充」机会作废（卡片 + pending 一起清）。
                        if (pendingFeedbackNote != null) {
                            android.util.Log.i("LoyFloating", "[反馈引导] 新局边界 ⇒ 局末补充机会作废")
                            pendingFeedbackNote = null
                            battleOverlayWindow?.dismissFeedbackPrompt()
                        }
                        hideBattleOverlay()
                        resetBattleOverlayTabs()
                        // 上一局缓存状态不得作为新局兜底内容（否则会显示上一局数据）。
                        lastOverlayState = null
                    }
                }
                // **战斗卡显示不再只依赖 MainActivity**：游戏前台时 Activity 可能已被系统
                // 回收/未绑定服务，旧实现 showBattleOverlay 只在 Activity 的 collector 里调用，
                // 造成「协议已 BATTLE、首发面板能开、战斗面板却完全不出」（2026-10-26 实机：
                // 17:48:33 STARTER→BATTLE 后无任何 showBattleOverlay 日志）。
                // 服务自身也持有 engineManager，BATTLE+userEntered 即兜底显示；引擎未就绪时
                // 先显示一个 ready=false 的空壳，至少让用户看到「对局已开始」而不是完全无反馈。
                if (snapshot.phase == ProtocolSessionState.BATTLE && snapshot.userEntered) {
                    // 服务只拿得到 MainActivity 推来的最后一次状态；没有状态时显示空壳，
                    // 绝不把上一局缓存当本局内容（新局边界已清 lastOverlayState）。
                    val state = lastOverlayState ?: protocolFallbackOverlayState()
                    if (lastOverlayState == null) {
                        android.util.Log.i("LoyFloating", "战斗卡服务兜底：无 Activity 状态，先显示空壳")
                    }
                    showBattleOverlay(state)
                    return@collect
                }
                if (snapshot.phase != ProtocolSessionState.SETTLE) return@collect
                if (settledEpochHandled == snapshot.epoch) return@collect
                // 2026-12-24 反馈引导批：本局点过「反馈」且战斗卡在场 ⇒ 延迟收场，面板
                // 就地弹「补充描述」卡片（提交/跳过后走统一收场漏斗）；卡片不可见（HUD 档/
                // 手动收起）或机会不匹配（点击在上一纪元）时照常收场（机会作废）。仅协议结算
                // 触发——手动结束走 MainActivity 收场漏斗立即 teardown（对齐 Windows 有意收窄）。
                val pfNow = pendingFeedbackNote
                if (pfNow != null && pfNow.epoch == snapshot.epoch && battleOverlayWindow?.isShown == true) {
                    settledEpochHandled = snapshot.epoch
                    android.util.Log.i(
                        "LoyFloating",
                        "[反馈引导] 协议结算 ⇒ 延迟收场，面板弹「补充描述」卡片（feedbackId=${pfNow.feedbackId ?: "无"}）",
                    )
                    battleOverlayWindow?.showFeedbackPrompt()
                    return@collect
                }
                settledEpochHandled = snapshot.epoch
                resetAssistantWindows("协议结算（0x132c）")
            }
        }
    }

    /**
     * 显示漏斗（ADR-183 批3）：**一切「收场」走同一出口**。
     *
     * 实际实现效果：首发面板 + 战斗浮窗 + 浮窗分页一次收敛，禁止各路径各自 hide
     * （旧实现「结算 hide 一处、新局 hide 另一处」，漏一个就出一次残留）。
     * 调用方：协议结算（本类 observer）、`MainActivity` 的结束对局确认。
     */
    fun resetAssistantWindows(reason: String) {
        android.util.Log.i("LoyFloating", "显示漏斗收场：$reason")
        // 2026-12-24 反馈引导批：收场漏斗一并作废局末补充机会（手动结束等路径结算不弹卡）。
        pendingFeedbackNote = null
        battleOverlayWindow?.dismissFeedbackPrompt()
        hideLineupPanel()
        hideBattleOverlay()
        resetBattleOverlayTabs()
    }

    /** SETTLE 收场观察者（随服务销毁取消）。 */
    private var protocolSettleJob: kotlinx.coroutines.Job? = null

    /** 已执行收场的纪元（防同一结算重复收场）。 */
    private var settledEpochHandled: Long = -1L

    /** 已观测到的协议纪元（新局边界检测）。 */
    private var lastProtocolEpochSeen: Long = 0L

    /** 协议面板的精灵搜索名录（进程级共享；MainActivity 加载后写入，见 [ProtocolPetCatalog]）。 */
    private val protocolPetCatalog: List<String>
        get() = ProtocolPetCatalog.names

    /**
     * 协议名单 → 首发面板载荷（`state=result`，与视觉链路载荷同形）。
     *
     * 协议 `0x1316` 只给昵称/显示名：先填 `name`/`nickname` 让面板秒出可读内容，
     * `form` 留空交视觉识别补；`protocolSourced=true` 供面板区分来源（不冒充视觉置信度）。
     * `petList` = 宿主注入的搜索名录——**不可漏**（视觉链 2026-08-27 踩过同坑：漏注入
     * ⇒ 槽位编辑搜索恒空，「输全名也搜不到」，2026-10-23 实机复现）。
     */
    private fun buildProtocolLineupPayload(probe: ProtocolCaptureProbe.State): String {
        fun slots(
            lineup: String,
            roster: List<ProtocolCaptureProbe.RosterRow>,
            creatures: List<String>,
        ): org.json.JSONArray {
            val nicknames = lineup.split(' ').filter { it.isNotBlank() }
            return org.json.JSONArray().apply {
                for (i in 0 until 6) {
                    val slot = i + 1
                    val nickname = nicknames.getOrNull(i)?.takeIf { it.isNotBlank() } ?: ""
                    val entry = roster.firstOrNull { it.slot == slot }
                    // 名单链（Windows 同口径）：roster 物种名 > creature 形态级名 > 0x3bc 昵称
                    val species = entry?.name?.takeIf { it.isNotBlank() }
                        ?: creatures.getOrNull(i)?.takeIf { it.isNotBlank() }
                        ?: ""
                    val form = entry?.form ?: ""
                    put(org.json.JSONObject().apply {
                        // 物种/形态来自 0x132c 协议身份层（confId→图鉴）；昵称来自 0x1316。
                        // 身份层未到时才用昵称占位（视觉识别随后补形态）。
                        put("name", species.ifBlank { nickname })
                        put("form", form)
                        put("nickname", nickname)
                        put("isRandom", false)
                        put(
                            "confidence",
                            when {
                                species.isNotBlank() -> 1.0
                                nickname.isNotBlank() -> 0.9
                                else -> 0.0
                            },
                        )
                    })
                }
            }
        }
        val enemyNames = probe.enemyLineup.split(' ').count { it.isNotBlank() }
        return org.json.JSONObject().apply {
            put("state", "result")
            put("tier", "")
            // 敌方名单是否不可见：**协议判据**（ADR-173 / ADR-255 D7）。
            // 桌面 `76b371068` ① 口径：**协议名单优先**——≥5 只即视为可见（游戏可能只给 5 只），
            // 段位/视觉判据只在协议也没名单时生效。旧实现要求满 6 只才可见，实机「协议已给全
            // 名单仍勾着敌方不可见」。
            put("enemyHidden", enemyHiddenByProtocol(probe))
            put("myScore", "")
            put("enemyScore", "")
            put("myPlayerName", "")
            // 对手昵称来自 0x3bc `f1.f2.f3`（V59 金标准）；未获得 = 空串（不猜）。
            put("enemyPlayerName", probe.opponentNickname)
            put("myLineup", slots(probe.myLineup, probe.myRoster, probe.creatureMy))
            put("enemyLineup", slots(probe.enemyLineup, probe.enemyRoster, probe.creatureEnemy))
            // 搜索名录（槽位编辑搜索的数据源）：与视觉链载荷同字段；空 = 名录未注入
            //（宿主 DB 未就绪），面板搜索降级为「未找到」。
            put("petList", org.json.JSONArray(protocolPetCatalog))
            // **阵容代入候选**（2026-10-24 用户口径「UI 根本没有阵容代入相关的」）：
            // 仅列名单 6/6 精确命中的本地队伍（含槽级配装），面板可选中并确认；
            // 空数组 = 无精确命中（面板照常显示协议名单，不擅自代入）。
            put(
                "teamMatches",
                runCatching { org.json.JSONArray(protocolTeamMatchesJson) }
                    .getOrDefault(org.json.JSONArray()),
            )
            put("protocolSourced", true)
            // 段位徽章（2026-11-03）：协议模式下面板走本载荷，段位识别结果由
            // TierBadgeProbe 单例按对局纪元异步产出并在本字段透出（pending → 结论）。
            runCatching {
                com.loyshowdown.app.overlay.TierBadgeProbe.ensure(this@FloatingBallService, probe.epoch)
                put("tierBadge", com.loyshowdown.app.overlay.TierBadgeProbe.json(probe.epoch))
            }
        }.toString()
    }

    /**
     * 敌方名单是否「不可见」（ADR-255 D7；桌面 `76b371068` ① 同口径）。
     *
     * **协议名单优先**：`0x3bc` 敌方 ≥5 只 ⇒ 一律视为可见（游戏可能只下发 5 只）。
     * 只有协议也没名单（<5）时才判不可见——段位/视觉判据在面板侧仅作 tier=unknown 的手动回退。
     * 单点为的是「载荷」与「补齐补渲染」两处判据**不允许分叉**。
     */
    private fun enemyHiddenByProtocol(probe: ProtocolCaptureProbe.State): Boolean {
        val names = probe.enemyLineup.split(' ').count { it.isNotBlank() }
        return names < 5
    }

    val isCaptureAuthorized: Boolean
        get() = screenCaptureManager.isAuthorized

    // ── 通知栏 ──────────────────────────────────────────────────

    /**
     * 启动前台服务（区分 Android 14+ 的服务类型）。
     *
     * 实际实现效果（2026-08-07）：
     * - Android 14+：以 specialUse 类型启动（mediaProjection 类型须获得截屏授权后
     *   才可启动，授权成功后由 [setProjectionResult] 动态更新为 mediaProjection）
     * - API 26-33：旧式 startForeground（mediaProjection 类型非强制）
     */
    private fun startForegroundCompat() {
        val notification = buildNotification()
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.UPSIDE_DOWN_CAKE) {
            androidx.core.app.ServiceCompat.startForeground(
                this, NOTIFICATION_ID, notification,
                android.content.pm.ServiceInfo.FOREGROUND_SERVICE_TYPE_SPECIAL_USE
            )
        } else {
            startForeground(NOTIFICATION_ID, notification)
        }
    }

    private fun createNotificationChannel() {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            val mgr = getSystemService(NotificationManager::class.java)
            val channel = NotificationChannel(
                CHANNEL_ID,
                "悬浮战斗助手",
                NotificationManager.IMPORTANCE_LOW
            ).apply {
                description = "保持悬浮战斗助手在后台运行"
                setShowBadge(false)
            }
            // 离线分析完成/失败提示：DEFAULT 级别，可发声，便于长时间分析后及时获知结果
            val analysisChannel = NotificationChannel(
                CHANNEL_ID_ANALYSIS,
                "离线分析",
                NotificationManager.IMPORTANCE_DEFAULT
            ).apply {
                description = "录制视频离线分析进度与完成提示"
                setShowBadge(false)
            }
            mgr.createNotificationChannel(channel)
            mgr.createNotificationChannel(analysisChannel)
        }
    }

    /** 分析期间的 PendingIntent（点击回到主界面）。 */
    private fun mainPendingIntent(): PendingIntent = PendingIntent.getActivity(
        this, 0,
        Intent(this, MainActivity::class.java),
        PendingIntent.FLAG_IMMUTABLE
    )

    /**
     * 更新常驻通知为「分析进度」样式（2026-08-29）。
     *
     * 单次分析可达 2000+ 帧 / 约 50 分钟，此前只能靠 logcat 观察进度。
     * 进度条直接显示在通知栏，完成/失败后另发一条可滑掉的结果通知并恢复常驻样式。
     */
    private fun showAnalysisProgress(done: Int, total: Int) {
        val nm = getSystemService(NotificationManager::class.java)
        val pct = if (total > 0) done * 100 / total else 0
        val n = NotificationCompat.Builder(this, CHANNEL_ID)
            .setContentTitle("正在分析录制")
            .setContentText("$done / $total 帧（$pct%）")
            .setSmallIcon(R.drawable.ic_notification)
            .setProgress(total, done, false)
            .setOngoing(true)
            .setOnlyAlertOnce(true)
            .setContentIntent(mainPendingIntent())
            .build()
        nm.notify(NOTIFICATION_ID, n)
    }

    /** 分析结束：恢复常驻通知样式，并发出结果通知。 */
    private fun notifyAnalysisFinished(success: Boolean, detail: String) {
        val nm = getSystemService(NotificationManager::class.java)
        runCatching { nm.notify(NOTIFICATION_ID, buildNotification()) }
        val n = NotificationCompat.Builder(this, CHANNEL_ID_ANALYSIS)
            .setContentTitle(if (success) "分析完成" else "分析失败")
            .setContentText(detail)
            .setSmallIcon(R.drawable.ic_notification)
            .setAutoCancel(true)
            .setContentIntent(mainPendingIntent())
            .build()
        nm.notify(NOTIFICATION_ID_ANALYSIS, n)
    }

    /**
     * 前台常驻通知（ADR-265 D6）：标题固定，**正文随阶段变化**并带「关闭助手」动作。
     *
     * 背景：旧实现文案恒为「点击悬浮球截取屏幕」——已与协议为主的现实不符（点球是开局/结束，
     * 不是截图），且通知栏是球被遮挡/拖出屏时唯一可见的入口，必须能停。
     *
     * @param text 正文（阶段文案；缺省 = 待机）
     */
    private fun buildNotification(text: String = NOTIFICATION_TEXT_IDLE): Notification {
        val pendingIntent = PendingIntent.getActivity(
            this, 0,
            Intent(this, MainActivity::class.java),
            PendingIntent.FLAG_IMMUTABLE
        )
        // 动作 = 服务自身命令（不经 Activity，后台也能停）；幂等：服务已停时 Intent 不会送达。
        val stopIntent = PendingIntent.getService(
            this, 1,
            Intent(this, FloatingBallService::class.java).setAction(ACTION_STOP_ASSISTANT),
            PendingIntent.FLAG_IMMUTABLE
        )

        return NotificationCompat.Builder(this, CHANNEL_ID)
            .setContentTitle("悬浮战斗助手运行中")
            .setContentText(text)
            .setSmallIcon(R.drawable.ic_notification)
            .setContentIntent(pendingIntent)
            .addAction(0, "关闭助手", stopIntent)
            .setOngoing(true)
            .build()
    }

    /** 通知正文（阶段单源：ProtocolSessionPhase，不另造状态）。 */
    private fun phaseNotificationText(snapshot: ProtocolSessionPhase.Snapshot): String {
        val probe = ProtocolCaptureProbe.state.value
        return when (snapshot.phase) {
            ProtocolSessionState.STARTER -> "首发阶段 · 点球查看首发面板"
            ProtocolSessionState.BATTLE ->
                if (probe.roundNo >= 0) "对局中 · 回合 ${probe.roundNo}" else "对局中"
            ProtocolSessionState.SETTLE -> "本局已结束 · 等待下一局"
            else -> NOTIFICATION_TEXT_IDLE
        }
    }

    /**
     * 刷新常驻通知正文（**只在变化时** notify，防 2s 级刷屏/耗电）。
     *
     * 为什么不改标题：标题是「服务在跑」的稳定身份；正文才是状态面。
     */
    private fun refreshNotification(text: String) {
        if (text == notificationText) return
        notificationText = text
        val nm = getSystemService(NOTIFICATION_SERVICE) as NotificationManager
        runCatching { nm.notify(NOTIFICATION_ID, buildNotification(text)) }
            .onFailure { android.util.Log.w("LoyFloating", "通知刷新失败: ${it.javaClass.simpleName}") }
        android.util.Log.i("LoyFloating", "通知状态面 → $text")
    }

    // ── 悬浮球 UI ──────────────────────────────────────────────

    /**
     * 创建悬浮球 View 并添加到 WindowManager。
     *
     * 实际实现效果：
     * - 48dp 圆形半透明悬浮球，背景色 #4A90D9（蓝色），锁定态为半透明灰 0x668C8C8C
     * - 球心为应用高清图标剪影（2026-09-17 前为白色 "B" 文字）：运行态白、锁定态浅灰，
     *   单色 / 灰色版均由 ColorMatrixColorFilter 运行时派生（见 [ensureBallIcon]）
     * - TYPE_APPLICATION_OVERLAY 层级，始终显示在其他应用之上
     * - 支持拖拽移动 + 点击触发截图
     *
     * 闪退修复说明（2026-08-07）：
     * - 原实现把「自定义触摸 View」包进 FrameLayout 容器再 addView 到 windowManager，
     *   导致该 View 的 layoutParams 实际是 FrameLayout.LayoutParams，
     *   触摸 ACTION_DOWN 时强转为 WindowManager.LayoutParams 抛 ClassCastException → 应用闪退；
     *   且拖拽时 updateViewLayout(this) 的 this 非窗口级 View，同样会抛异常。
     * - 现改为单 View 方案：该 View 直接挂在 windowManager 下（layoutParams 即为
     *   WindowManager.LayoutParams），圆形背景与球心图标改由 onDraw 绘制。
     */
    private fun createFloatingBall() {
        // 悬浮窗权限门控（2026-09-20 新增）：
        // 缺权限时**绝不可**尝试 addView —— TYPE_APPLICATION_OVERLAY 会抛
        // WindowManager.BadTokenException（"permission denied for window type 2038"），
        // 而该异常在 Service.onCreate 链路内抛出会**直接杀死进程**。实测后果：新装用户
        // 未授权悬浮窗前，每次冷启动都被本服务带崩、进不去应用（与启动页图标崩溃叠加时表现为
        // 「反复停止」）。此处降级为「记日志 + 停止自身」，由设置页/引导流程在取得权限后重启服务。
        if (!android.provider.Settings.canDrawOverlays(this)) {
            android.util.Log.w(
                "LoyFloating",
                "createFloatingBall：缺少悬浮窗权限（canDrawOverlays=false），跳过创建并停止服务",
            )
            stopSelf()
            return
        }

        val ballSize = (BALL_SIZE_DP * resources.displayMetrics.density).toInt()

        val view = object : View(this) {
            private var initialX = 0
            private var initialY = 0
            private var initialTouchX = 0f
            private var initialTouchY = 0f
            private var moved = false

            override fun onDraw(canvas: Canvas) {
                super.onDraw(canvas)
                // 圆形背景：目标应用内为蓝色，非目标应用为置灰锁定态（半透明灰）
                ballCirclePaint.color = if (ballLocked) Tokens.Overlay.Grey.copy(alpha = 0.4f).toArgb() else Tokens.Overlay.Accent.copy(alpha = 0.8f).toArgb()
                canvas.drawCircle(width / 2f, height / 2f, width / 2f, ballCirclePaint)
                // 球心图标（2026-09-17 由原「B」文字改为应用高清图标，居中、边长 = 球径 ×
                // BALL_ICON_RATIO）：单色/灰色版由 colorFilter 运行时派生，无灰色图片资源。
                // 图标资源异常时静默退回纯圆底，不影响点击/拖拽/长按主链路。
                val icon = this@FloatingBallService.ensureBallIcon(width) ?: return
                ballIconPaint.colorFilter =
                    if (ballLocked) ballIconFilterOff else ballIconFilterOn
                val side = width * BALL_ICON_RATIO
                val left = (width - side) / 2f
                val top = (height - side) / 2f
                ballIconDst.set(left, top, left + side, top + side)
                canvas.drawBitmap(icon, null, ballIconDst, ballIconPaint)
            }

            override fun onTouchEvent(event: MotionEvent): Boolean {
                when (event.action) {
                    MotionEvent.ACTION_DOWN -> {
                        // 该 View 直接挂在 windowManager 下，
                        // layoutParams 即为 WindowManager.LayoutParams，可安全强转
                        val lp = layoutParams as WindowManager.LayoutParams
                        initialX = lp.x
                        initialY = lp.y
                        initialTouchX = event.rawX
                        initialTouchY = event.rawY
                        moved = false
                        // ADR-297 P2：长按 = 对讲机式语音采集（原「录制/分析」菜单入口已移除）。
                        // 兜底先收口上一次可能残留的录音（手势被 CANCEL 时不会走到 ACTION_UP）。
                        this@FloatingBallService.stopNoteCapture()
                        ballLongPressFired = false
                        this@FloatingBallService.cancelBallLongPress()
                        val ballView = this
                        val r = Runnable {
                            ballLongPressFired = true
                            this@FloatingBallService.startNoteCapture(ballView)
                        }
                        ballLongPressRunnable = r
                        // 必须与 cancelBallLongPress 使用同一个 Handler 实例，
                        // 否则 removeCallbacks 无法取消（target 不同）。
                        ballLongPressHandler.postDelayed(r, BALL_LONG_PRESS_MS)
                        return true
                    }
                    MotionEvent.ACTION_MOVE -> {
                        val dx = event.rawX - initialTouchX
                        val dy = event.rawY - initialTouchY
                        if (dx * dx + dy * dy > CLICK_THRESHOLD_PX * CLICK_THRESHOLD_PX) {
                            moved = true
                        }
                        if (moved && !ballLongPressFired) {
                            this@FloatingBallService.cancelBallLongPress()
                            val params = layoutParams as WindowManager.LayoutParams
                            params.x = initialX + dx.toInt()
                            params.y = initialY + dy.toInt()
                            windowManager.updateViewLayout(this, params)
                        }
                        return true
                    }
                    MotionEvent.ACTION_UP -> {
                        this@FloatingBallService.cancelBallLongPress()
                        if (ballLongPressFired) {
                            // ADR-297 P2：松手即停（<500ms 由 stopNoteCapture 内部丢弃）
                            this@FloatingBallService.stopNoteCapture()
                        } else if (!moved) {
                            onBallClick()
                        }
                        performClick()
                        return true
                    }
                }
                return super.onTouchEvent(event)
            }
        }

        val params = WindowManager.LayoutParams(
            ballSize, ballSize,
            WindowManager.LayoutParams.TYPE_APPLICATION_OVERLAY,
            WindowManager.LayoutParams.FLAG_NOT_FOCUSABLE or
                WindowManager.LayoutParams.FLAG_LAYOUT_NO_LIMITS,
            PixelFormat.TRANSLUCENT
        ).apply {
            gravity = Gravity.TOP or Gravity.START
            x = 0
            y = 200
            // 解决「看不见的墙」：默认 overlay 窗口避开左侧挖孔，悬浮球拖到摄像头右缘即被拦。
            // 设置此模式让悬浮球可拖入含挖孔的真实左侧边缘（2026-08-29）。
            layoutInDisplayCutoutMode =
                WindowManager.LayoutParams.LAYOUT_IN_DISPLAY_CUTOUT_MODE_ALWAYS
        }

        floatingBallView = view
        // 兜底：权限竞态（授权被撤回）/ 显示异常等仍可能拒绝 addView，同样不得让进程崩
        try {
            windowManager.addView(view, params)
        } catch (e: Exception) {
            android.util.Log.w("LoyFloating", "createFloatingBall：addView 被拒，降级为不显示悬浮球", e)
            floatingBallView = null
            stopSelf()
        }
    }

    /**
     * 懒加载并缓存球心图标位图（2026-09-17）。
     *
     * 源图 = [R.mipmap.ic_launcher_transparent]（应用高清图标，各密度均为字形级透明，
     * 无满幅白底，可安全压在圆底上），与 Windows 端 `desktop-app/public/ball_icon.png`
     * **同源同图**（后者由 xxxhdpi 该文件复制而来），保证两端球心观感一致（L1-016 收敛
     * 不变量）。单色化 / 灰色版不落资源，由 [ballIconFilterOn] / [ballIconFilterOff]
     * 在绘制时派生。
     *
     * 只在球径变化时重新 decode + scale（onDraw 每帧调用，帧内不可做此事，L1-009）；
     * 资源异常返回 null，由 onDraw 退回「纯圆底」，不影响点击/拖拽主链路（L2-015 兜底）。
     */
    private fun ensureBallIcon(ballSizePx: Int): Bitmap? {
        if (ballSizePx <= 0) return null
        val target = (ballSizePx * BALL_ICON_RATIO).toInt().coerceAtLeast(1)
        ballIconBitmap?.let { if (it.width == target) return it }
        return try {
            val src = BitmapFactory.decodeResource(resources, R.mipmap.ic_launcher_transparent)
                ?: return null
            val scaled = Bitmap.createScaledBitmap(src, target, target, true)
            if (scaled !== src) src.recycle()
            ballIconBitmap?.recycle()
            ballIconBitmap = scaled
            scaled
        } catch (e: Exception) {
            android.util.Log.w("LoyFloating", "球心图标解码失败，退回纯圆底: ${e.message}")
            null
        }
    }

    private fun removeFloatingBall() {
        floatingBallView?.let {
            windowManager.removeView(it)
            floatingBallView = null
        }
    }

    // ── 短暂提示浮窗（确认后反馈，2026-08-08）────────────────────

    /**
     * 显示短暂提示浮窗（约 1.8s 后自动消失）。
     *
     * 背景：确认首发后 Flutter 侧是**应用内**跳转战斗记录页，用户在游戏
     * 界面看不到任何反馈 → 「确认后一个浮窗都没有」。此浮窗以系统 Overlay
     * 显示在游戏之上，提示用户已进入对局记录、战斗中点击悬浮球识别战场。
     */
    fun showBriefNote(text: String, durationMs: Long = 6000) {
        // 同文案 4 秒防抖：uiState 状态流一帧多次发射时不重复闪提示条
        val now = android.os.SystemClock.elapsedRealtime()
        if (text == lastBriefText && now - lastBriefAtMs < 4000) return
        lastBriefText = text
        lastBriefAtMs = now
        removeBriefNote()
        val height = dpPx(38)
        val note = TextView(this).apply {
            this.text = text
            textSize = 13f
            setTextColor(android.graphics.Color.WHITE)
            gravity = Gravity.CENTER
            setPadding(dpPx(16), 0, dpPx(16), 0)
            background = GradientDrawable().apply {
                shape = GradientDrawable.RECTANGLE
                setColor(Tokens.Overlay.Surface.copy(alpha = 0.9f).toArgb())
                cornerRadius = height / 2f
                setStroke(dpPx(1), Tokens.Overlay.Accent.toArgb())
            }
        }
        val params = WindowManager.LayoutParams(
            WindowManager.LayoutParams.WRAP_CONTENT,
            height,
            WindowManager.LayoutParams.TYPE_APPLICATION_OVERLAY,
            WindowManager.LayoutParams.FLAG_NOT_FOCUSABLE,
            PixelFormat.TRANSLUCENT
        ).apply {
            gravity = Gravity.TOP or Gravity.CENTER_HORIZONTAL
            y = (resources.displayMetrics.heightPixels * 0.16).toInt()
        }
        try {
            windowManager.addView(note, params)
        } catch (e: Exception) {
            android.util.Log.e("LoyFloating", "showBriefNote addView 失败: ${e.message}")
            return
        }
        briefNoteView = note
        val runnable = Runnable { removeBriefNote() }
        briefNoteHideRunnable = runnable
        briefNoteHideHandler.postDelayed(runnable, durationMs)
    }

    /** 移除短暂提示浮窗（幂等）。 */
    private fun removeBriefNote() {
        briefNoteHideRunnable?.let {
            briefNoteHideHandler.removeCallbacks(it)
        }
        briefNoteHideRunnable = null
        briefNoteView?.let {
            try {
                windowManager.removeView(it)
            } catch (_: Exception) {
                // View 可能已移除，忽略
            }
            briefNoteView = null
        }
    }

    // ── 对局录制 / 离线分析（2026-08-29 · 仅悬浮球弹菜单）────────────

    /** 惰性创建录制管理器并挂接状态回调。 */
    private fun ensureRecordingManager(): RecordingManager {
        recordingManager?.let { return it }
        val mgr = RecordingManager(this)
        mgr.onRecordingStateChanged = { isRec, file ->
            android.util.Log.i("LoyFloating", "录制状态: isRecording=$isRec file=${file?.name}")
        }
        recordingManager = mgr
        return mgr
    }

    /**
     * 长按悬浮球弹出「录制/分析」菜单（2026-08-29 · 入口仅悬浮球弹菜单）。
     * 实际实现效果：菜单显示在悬浮球右侧，含「开始/停止录制」「分析最近录制」「收起」三项；
     * 菜单与点击悬浮球的实时截图识别**互不干扰**（各自独立投影会话）。
     */
    private fun showRecordingMenu() {
        val ball = floatingBallView ?: return
        val ballLp = ball.layoutParams as WindowManager.LayoutParams
        val mgr = ensureRecordingManager()
        hideAssistantSettings() // ADR-103 批 A3：菜单与设置卡互斥，防叠窗

        val width = dpPx(168)
        val menu = LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL
            setPadding(dpPx(8), dpPx(6), dpPx(8), dpPx(6))
            background = GradientDrawable().apply {
                shape = GradientDrawable.RECTANGLE
                setColor(Tokens.Overlay.Surface.copy(alpha = 0.95f).toArgb())
                cornerRadius = dpPx(12).toFloat()
                setStroke(dpPx(1), Tokens.Overlay.Accent.copy(alpha = 0.4f).toArgb())
            }
            addView(menuItemView("◉ ${if (mgr.isRecording) "停止录制" else "开始录制"}", width) {
                if (mgr.isRecording) stopRecording() else startRecordingFlow()
            })
            addView(menuItemView("⚙ 分析最近录制", width) {
                analyzeLastRecording()
            })
            // ADR-103 批 A3（D1=B）：助手设置入口（军师档位等，写 prefs + 回调即时生效）
            addView(menuItemView("⚙ 助手设置", width) {
                showAssistantSettings()
            })
            // 实机 2026-11-02「VPN 关不掉」：球与识别服务是两条独立生命周期，菜单必须能一并关掉
            // （旧菜单只有「收起」，用户关球后 VPN 仍在前台且界面上再无入口）。
            addView(menuItemView("✕ 关闭助手（含识别服务）", width) {
                closeAssistantFromBall()
            })
            addView(menuItemView("✕ 收起", width) { /* 仅收起菜单 */ })
        }

        val params = WindowManager.LayoutParams(
            WindowManager.LayoutParams.WRAP_CONTENT,
            WindowManager.LayoutParams.WRAP_CONTENT,
            WindowManager.LayoutParams.TYPE_APPLICATION_OVERLAY,
            WindowManager.LayoutParams.FLAG_NOT_FOCUSABLE,
            PixelFormat.TRANSLUCENT
        ).apply {
            gravity = Gravity.TOP or Gravity.START
            val menuX = ballLp.x + ballLp.width + dpPx(8)
            x = menuX.coerceAtMost(
                (resources.displayMetrics.widthPixels - width - dpPx(8)).coerceAtLeast(0)
            )
            y = ballLp.y.coerceAtLeast(dpPx(4))
            layoutInDisplayCutoutMode =
                WindowManager.LayoutParams.LAYOUT_IN_DISPLAY_CUTOUT_MODE_ALWAYS
        }

        hideRecordingMenu()
        recordingMenuView = menu
        try {
            windowManager.addView(menu, params)
        } catch (e: Exception) {
            android.util.Log.e("LoyFloating", "录制菜单 addView 失败: ${e.message}")
            recordingMenuView = null
        }
    }

    /** 构建录制菜单单行（悬浮球右侧竖向排列）。 */
    private fun menuItemView(text: String, width: Int, onClick: () -> Unit): TextView =
        TextView(this).apply {
            this.text = text
            textSize = 13f
            setTextColor(android.graphics.Color.WHITE)
            gravity = Gravity.CENTER_VERTICAL
            minimumWidth = width
            setPadding(dpPx(10), dpPx(10), dpPx(10), dpPx(10))
            setOnClickListener {
                hideRecordingMenu()
                onClick()
            }
        }

    /** 收起录制/分析菜单（幂等）。 */
    private fun hideRecordingMenu() {
        recordingMenuView?.let {
            try {
                windowManager.removeView(it)
            } catch (_: Exception) {
                // View 可能已移除，忽略
            }
            recordingMenuView = null
        }
    }

    // ── 助手设置浮层卡（ADR-103 批 A3 · D1=B/D2 用户拍板 2026-10-12）────────

    /**
     * 从悬浮球菜单「关闭助手（含识别服务）」：**一并**关掉悬浮球与协议采集（VPN）。
     *
     * 实机 2026-11-02：旧菜单只有「收起」，用户关球后 `ProtocolCaptureVpnService` 仍在前台，
     * 且此时界面上已无停止入口（首页卡片要等重新进前台才刷新）。此处按「关闭助手」语义
     * 做单点收敛：意图位 false（防 resume 复活）→ 停采集（幂等 stopService）→ 停自身。
     */
    private fun closeAssistantFromBall() {
        android.util.Log.i("LoyFloating", "悬浮球菜单：关闭助手（含识别服务）")
        com.loyshowdown.app.data.AssistantPowerStore.setEnabled(this, false)
        runCatching { ProtocolCaptureProbe.stop(this) }
        hideAssistantSettings()
        stopSelf()
    }

    /**
     * 显示「助手设置」浮层卡（D2 对比稿落地形态：280dp Overlay 深色卡）。
     *
     * 实际实现效果：标题「助手设置」+ 当前档胶囊 → 说明行 → 三档单选行（快速/均衡/深度，
     * 预算标注取 `grade_config` 真值 ≈0.2s/≈0.8s/≈2s，L1-018 不另造口径）→ 来源脚注 → 收起行。
     * 点选即写 `floating_overlay` prefs 的 [AdvisorGradeUi.PREFS_KEY] 并经
     * [onAdvisorGradeChanged] 通知 MainActivity 即时生效（引擎侧 `setAdvisorGrade`），
     * 随后自动收起；对局外/引擎未开局时写入仅持久化（下次开局回读生效）。
     */
    private fun showAssistantSettings() {
        hideAssistantSettings()
        val ball = floatingBallView ?: return
        val ballLp = ball.layoutParams as WindowManager.LayoutParams
        val width = dpPx(280)
        val current = currentAdvisorGrade()

        val card = LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL
            setPadding(dpPx(16), dpPx(14), dpPx(16), dpPx(10))
            background = GradientDrawable().apply {
                shape = GradientDrawable.RECTANGLE
                setColor(Tokens.Overlay.Surface.copy(alpha = 0.97f).toArgb())
                cornerRadius = dpPx(14).toFloat()
                setStroke(dpPx(1), Tokens.Overlay.Accent.copy(alpha = 0.4f).toArgb())
            }
            // 标题行：助手设置 + 当前档胶囊
            addView(LinearLayout(this@FloatingBallService).apply {
                orientation = LinearLayout.HORIZONTAL
                gravity = Gravity.CENTER_VERTICAL
                addView(TextView(this@FloatingBallService).apply {
                    text = "助手设置"
                    textSize = 15f
                    setTextColor(android.graphics.Color.WHITE)
                    typeface = android.graphics.Typeface.DEFAULT_BOLD
                })
                addView(TextView(this@FloatingBallService).apply {
                    text = AdvisorGradeUi.currentLabel(current)
                    textSize = 11f
                    setTextColor(Tokens.Overlay.Accent.toArgb())
                    background = GradientDrawable().apply {
                        setColor(Tokens.Overlay.Accent.copy(alpha = 0.16f).toArgb())
                        cornerRadius = dpPx(4).toFloat()
                    }
                    setPadding(dpPx(8), dpPx(2), dpPx(8), dpPx(2))
                    layoutParams = LinearLayout.LayoutParams(
                        LinearLayout.LayoutParams.WRAP_CONTENT,
                        LinearLayout.LayoutParams.WRAP_CONTENT,
                    ).apply { marginStart = dpPx(10) }
                })
            })
            addView(TextView(this@FloatingBallService).apply {
                text = "军师算力档位：档位越高思考越深、出建议越慢；切换立即生效，无需重开局。"
                textSize = 11f
                setTextColor(android.graphics.Color.argb(0x8C, 0xFF, 0xFF, 0xFF))
                setPadding(0, dpPx(4), 0, dpPx(10))
            })
            // 三档单选行（当前档高亮；点选即写 prefs + 回调 + 收起）
            for (opt in AdvisorGradeUi.OPTIONS) {
                addView(gradeOptionRow(opt, selected = opt.value == current, width) {
                    applyAdvisorGrade(opt.value)
                })
            }
            // ADR-214：自动开局开关（与桌面设置页同名同义；点选即落盘 + 重渲染本卡）
            val autoEnabled = AutoStartUi.isEnabled(this@FloatingBallService)
            addView(TextView(this@FloatingBallService).apply {
                text = "自动开局 · ${if (autoEnabled) "已开启（首发 6 只出现即打开）" else "已关闭（点球才开局）"}"
                textSize = 12f
                setTextColor(
                    if (autoEnabled) Tokens.Overlay.Accent.toArgb()
                    else android.graphics.Color.argb(0xB3, 0xFF, 0xFF, 0xFF)
                )
                setPadding(dpPx(2), dpPx(10), dpPx(2), dpPx(10))
                setOnClickListener {
                    val next = !AutoStartUi.isEnabled(this@FloatingBallService)
                    AutoStartUi.setEnabled(this@FloatingBallService, next)
                    android.util.Log.i("LoyFloating", "自动开局 → $next（prefs 已持久化）")
                    showBriefNote(if (next) "自动开局已开启：首发界面出现即打开" else "自动开局已关闭：点球才开局")
                    // 重渲染本卡以更新状态文案（addView 是同步的，立即调安全）
                    showAssistantSettings()
                }
            })
            addView(TextView(this@FloatingBallService).apply {
                text = "预算来自引擎 grade_config · 后续设置项在此卡追加"
                textSize = 10f
                setTextColor(android.graphics.Color.argb(0x66, 0xFF, 0xFF, 0xFF))
                setPadding(dpPx(2), dpPx(8), dpPx(2), dpPx(2))
            })
            addView(TextView(this@FloatingBallService).apply {
                text = "✕ 收起"
                textSize = 12f
                setTextColor(Tokens.Overlay.Grey.toArgb())
                gravity = Gravity.CENTER
                setPadding(0, dpPx(8), 0, dpPx(2))
                setOnClickListener { hideAssistantSettings() }
            })
        }

        val params = WindowManager.LayoutParams(
            WindowManager.LayoutParams.WRAP_CONTENT,
            WindowManager.LayoutParams.WRAP_CONTENT,
            WindowManager.LayoutParams.TYPE_APPLICATION_OVERLAY,
            WindowManager.LayoutParams.FLAG_NOT_FOCUSABLE,
            PixelFormat.TRANSLUCENT
        ).apply {
            gravity = Gravity.TOP or Gravity.START
            val menuX = ballLp.x + ballLp.width + dpPx(8)
            x = menuX.coerceAtMost(
                (resources.displayMetrics.widthPixels - width - dpPx(8)).coerceAtLeast(0)
            )
            y = ballLp.y.coerceAtLeast(dpPx(4))
            layoutInDisplayCutoutMode =
                WindowManager.LayoutParams.LAYOUT_IN_DISPLAY_CUTOUT_MODE_ALWAYS
        }
        assistantSettingsView = card
        try {
            windowManager.addView(card, params)
        } catch (e: Exception) {
            android.util.Log.e("LoyFloating", "助手设置卡 addView 失败: ${e.message}")
            assistantSettingsView = null
        }
    }

    /** 单档行：选中圆点 + 名称/说明 + 预算标注；当前档 accent 底高亮。 */
    private fun gradeOptionRow(
        opt: AdvisorGradeOption,
        selected: Boolean,
        width: Int,
        onClick: () -> Unit,
    ): View = LinearLayout(this).apply {
        orientation = LinearLayout.HORIZONTAL
        gravity = Gravity.CENTER_VERTICAL
        setPadding(dpPx(12), dpPx(9), dpPx(12), dpPx(9))
        minimumWidth = width
        background = GradientDrawable().apply {
            shape = GradientDrawable.RECTANGLE
            cornerRadius = dpPx(10).toFloat()
            if (selected) {
                setColor(Tokens.Overlay.Accent.copy(alpha = 0.18f).toArgb())
                setStroke(dpPx(1), Tokens.Overlay.Accent.copy(alpha = 0.55f).toArgb())
            } else {
                setColor(android.graphics.Color.argb(0x0D, 0xFF, 0xFF, 0xFF))
            }
        }
        setOnClickListener { onClick() }
        layoutParams = LinearLayout.LayoutParams(
            LinearLayout.LayoutParams.MATCH_PARENT,
            LinearLayout.LayoutParams.WRAP_CONTENT,
        ).apply { topMargin = dpPx(8) }

        addView(TextView(this@FloatingBallService).apply {
            text = if (selected) "●" else "○"
            textSize = 13f
            setTextColor(
                if (selected) Tokens.Overlay.Accent.toArgb()
                else android.graphics.Color.argb(0x59, 0xFF, 0xFF, 0xFF)
            )
            setPadding(0, 0, dpPx(10), 0)
        })
        addView(LinearLayout(this@FloatingBallService).apply {
            orientation = LinearLayout.VERTICAL
            layoutParams = LinearLayout.LayoutParams(0, LinearLayout.LayoutParams.WRAP_CONTENT, 1f)
            addView(TextView(this@FloatingBallService).apply {
                text = opt.label
                textSize = 13.5f
                setTextColor(android.graphics.Color.WHITE)
                typeface = android.graphics.Typeface.DEFAULT_BOLD
            })
            addView(TextView(this@FloatingBallService).apply {
                text = opt.desc
                textSize = 10.5f
                setTextColor(android.graphics.Color.argb(0x80, 0xFF, 0xFF, 0xFF))
            })
        })
        addView(TextView(this@FloatingBallService).apply {
            text = opt.budgetLabel
            textSize = 10f
            setTextColor(Tokens.Overlay.Accent.toArgb())
            typeface = android.graphics.Typeface.DEFAULT_BOLD
        })
    }

    /** 应用档位：写 prefs（下次开局回读）+ 回调即时生效 + 收起 + 反馈。 */
    private fun applyAdvisorGrade(value: String) {
        getSharedPreferences("floating_overlay", MODE_PRIVATE)
            .edit()
            .putString(AdvisorGradeUi.PREFS_KEY, value)
            .apply()
        onAdvisorGradeChanged?.invoke(value)
        hideAssistantSettings()
        showBriefNote("军师档位 → ${AdvisorGradeUi.optionFor(value).label}")
        android.util.Log.i("LoyFloating", "军师档位切换：$value（prefs 已持久化）")
    }

    /** 当前档位存储值（与 MainActivity 启动回读同键同源）。 */
    private fun currentAdvisorGrade(): String =
        getSharedPreferences("floating_overlay", MODE_PRIVATE)
            .getString(AdvisorGradeUi.PREFS_KEY, null) ?: AdvisorGradeUi.DEFAULT

    /** 收起助手设置卡（幂等）。 */
    private fun hideAssistantSettings() {
        assistantSettingsView?.let {
            try {
                windowManager.removeView(it)
            } catch (_: Exception) {
                // View 可能已移除，忽略
            }
            assistantSettingsView = null
        }
    }

    // ── 结束对局确认弹窗（2026-08-29 · 对局中再次点悬浮球弹出）────────

    /**
     * 显示「结束对局？」确认弹窗（系统 Overlay，居中显示）。
     *
     * 实际实现效果：半透明背景卡片，含提示文字 +「结束」红色按钮 +「继续」灰色按钮；
     * 点击「结束」触发 [onEndBattleRequested] 回调，点击「继续」或空白区收起弹窗。
     */
    private fun showEndBattleConfirm() {
        if (endBattleConfirmView != null) return // 防叠窗
        val density = resources.displayMetrics.density

        // 根容器：半透明遮罩 + 居中白色卡片
        val container = FrameLayout(this).apply {
            setOnClickListener { hideEndBattleConfirm() } // 点遮罩收起
        }
        val card = LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL
            gravity = Gravity.CENTER_HORIZONTAL
            setPadding(dpPx(24), dpPx(20), dpPx(24), dpPx(16))
            background = GradientDrawable().apply {
                shape = GradientDrawable.RECTANGLE
                setColor(Tokens.Overlay.Surface.copy(alpha = 0.95f).toArgb())
                cornerRadius = dpPx(16).toFloat()
                setStroke(dpPx(1), Tokens.Overlay.Accent.copy(alpha = 0.4f).toArgb())
            }
            setOnClickListener { /* 消费事件，不穿透到外层 container */ }
        }

        // 提示文字
        val titleText = TextView(this).apply {
            text = "结束对局？"
            textSize = 16f
            setTextColor(android.graphics.Color.WHITE)
            gravity = Gravity.CENTER
            setPadding(0, 0, 0, dpPx(8))
        }
        val descText = TextView(this).apply {
            text = "结束后将停止当前对局记录"
            textSize = 13f
            setTextColor(Tokens.Overlay.WhiteTranslucent.toArgb())
            gravity = Gravity.CENTER
            setPadding(0, 0, 0, dpPx(16))
        }

        // 按钮行
        val buttonRow = LinearLayout(this).apply {
            orientation = LinearLayout.HORIZONTAL
            gravity = Gravity.CENTER
        }
        // 「继续」按钮（灰色）
        val continueBtn = TextView(this).apply {
            text = "继续"
            textSize = 14f
            setTextColor(android.graphics.Color.WHITE)
            gravity = Gravity.CENTER
            setPadding(dpPx(20), dpPx(10), dpPx(20), dpPx(10))
            background = GradientDrawable().apply {
                shape = GradientDrawable.RECTANGLE
                setColor(Tokens.Overlay.TextSecondary.toArgb())
                cornerRadius = dpPx(20).toFloat()
            }
            setOnClickListener { hideEndBattleConfirm() }
        }
        // 「结束」按钮（红色）
        val endBtn = TextView(this).apply {
            text = "结束"
            textSize = 14f
            setTextColor(android.graphics.Color.WHITE)
            gravity = Gravity.CENTER
            setPadding(dpPx(20), dpPx(10), dpPx(20), dpPx(10))
            background = GradientDrawable().apply {
                shape = GradientDrawable.RECTANGLE
                setColor(Tokens.Overlay.Danger.toArgb())
                cornerRadius = dpPx(20).toFloat()
            }
            setOnClickListener {
                hideEndBattleConfirm()
                // 同步停止录制（如有进行中），再通知 MainActivity 清理对局
                if (recordingManager?.isRecording == true) stopRecording()
                onEndBattleRequested?.invoke()
            }
        }
        buttonRow.addView(continueBtn, LinearLayout.LayoutParams(
            LinearLayout.LayoutParams.WRAP_CONTENT,
            LinearLayout.LayoutParams.WRAP_CONTENT
        ).apply { rightMargin = dpPx(12) })
        buttonRow.addView(endBtn, LinearLayout.LayoutParams(
            LinearLayout.LayoutParams.WRAP_CONTENT,
            LinearLayout.LayoutParams.WRAP_CONTENT
        ))

        card.addView(titleText)
        card.addView(descText)
        card.addView(buttonRow)

        // 卡片居中
        val cardLp = FrameLayout.LayoutParams(
            dpPx(260),
            FrameLayout.LayoutParams.WRAP_CONTENT
        ).apply {
            gravity = Gravity.CENTER
        }
        container.addView(card, cardLp)

        val params = WindowManager.LayoutParams(
            WindowManager.LayoutParams.MATCH_PARENT,
            WindowManager.LayoutParams.MATCH_PARENT,
            WindowManager.LayoutParams.TYPE_APPLICATION_OVERLAY,
            WindowManager.LayoutParams.FLAG_NOT_FOCUSABLE,
            PixelFormat.TRANSLUCENT
        )
        try {
            windowManager.addView(container, params)
            endBattleConfirmView = container
        } catch (e: Exception) {
            android.util.Log.e("LoyFloating", "结束对局弹窗 addView 失败: ${e.message}")
            endBattleConfirmView = null
        }
    }

    /** 收起结束对局确认弹窗（幂等）。 */
    private fun hideEndBattleConfirm() {
        endBattleConfirmView?.let {
            try {
                windowManager.removeView(it)
            } catch (_: Exception) {}
            endBattleConfirmView = null
        }
    }

    /** 取消悬浮球长按计时（拖动/抬起/重按时复位）。 */
    private fun cancelBallLongPress() {
        ballLongPressRunnable?.let {
            // 必须与 postDelayed 使用同一 Handler 实例，否则移除失效（见 member 注释）。
            ballLongPressHandler.removeCallbacks(it)
        }
        ballLongPressRunnable = null
    }

    /**
     * 开始录制：主动使用时才弹系统录制授权窗（临时录屏授权不再作为常驻权限预授权）。
     * 录制启动成功后由 [setRecordingProjectionResult] 自动触发一次截图识别（等同点击悬浮球）。
     */
    private fun startRecordingFlow() {
        val mgr = ensureRecordingManager()
        if (mgr.isRecording) {
            showBriefNote("正在录制中，请先停止")
            return
        }
        onNeedsRecordingProjectionAuth?.invoke()
    }

    /** 停止录制并保存 MP4。 */
    private fun stopRecording() {
        val file = ensureRecordingManager().stop()
        if (file != null) {
            showBriefNote("已保存：${file.name}")
        } else {
            showBriefNote("录制已停止（无有效文件）")
        }
    }

    /**
     * 设置录制专用 MediaProjection 授权结果，启动录制（Android 14+）。
     * @return 是否启动成功。
     */
    fun setRecordingProjectionResult(resultCode: Int, data: Intent): Boolean {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.UPSIDE_DOWN_CAKE) {
            try {
                androidx.core.app.ServiceCompat.startForeground(
                    this, NOTIFICATION_ID, buildNotification(),
                    android.content.pm.ServiceInfo.FOREGROUND_SERVICE_TYPE_MEDIA_PROJECTION
                )
            } catch (e: Exception) {
                android.util.Log.e(
                    "LoyFloating",
                    "setRecordingProjectionResult: 更新服务类型失败 ${e.javaClass.simpleName}: ${e.message}", e
                )
            }
        }
        val ok = ensureRecordingManager().start(resultCode, data)
        android.util.Log.i("LoyFloating", "setRecordingProjectionResult: start=$ok")
        if (ok) {
            showBriefNote("开始录制…")
            // 开始录制自动触发一次截图识别（等同点击悬浮球，2026-08-30 用户需求）：
            // 先复位场景识别（清残留投票），再延时截屏——延时覆盖 moveTaskToBack(300ms)
            // 回游戏 + 界面渲染窗口期，确保截到游戏界面而非 App 授权页。
            onStartCaptureFromRecording?.invoke()
            scheduleStartCapture()
        } else {
            showBriefNote("录制启动失败")
        }
        return ok
    }

    /** 录制启动成功后延时调度一次截图识别（等同点击悬浮球，从当前帧开始识别首发）。 */
    private fun scheduleStartCapture() {
        cancelStartCapture()
        val runnable = Runnable {
            startCaptureRunnable = null
            if (ensureRecordingManager().isRecording) {
                android.util.Log.i("LoyFloating", "录制启动后自动触发截图识别（等同点击悬浮球）")
                captureScreen()
            } else {
                android.util.Log.w("LoyFloating", "scheduleStartCapture: 录制已停止，跳过自动截图识别")
            }
        }
        startCaptureRunnable = runnable
        startCaptureHandler.postDelayed(runnable, RECORD_START_CAPTURE_DELAY_MS)
    }

    /** 取消挂起的录制启动后自动截图识别。 */
    private fun cancelStartCapture() {
        startCaptureRunnable?.let { startCaptureHandler.removeCallbacks(it) }
        startCaptureRunnable = null
    }

    /**
     * 离线分析最近录制的 MP4（解码逐帧喂现有识别链路，产出结构化 JSON 存设备，可导出）。
     */
    private fun analyzeLastRecording() {
        val mgr = ensureRecordingManager()
        val video = mgr.lastOutputFile
        if (video == null || !video.exists()) {
            showBriefNote("暂无录制文件，请先长按悬浮球开始录制")
            return
        }
        if (offlineAnalyzer != null) {
            showBriefNote("正在分析，请稍候")
            return
        }
        val analyzer = OfflineAnalyzer(this)
        offlineAnalyzer = analyzer
        analyzer.onProgress = { done, total ->
            android.util.Log.i("LoyFloating", "离线分析进度 $done/$total")
            showAnalysisProgress(done, total)
        }
        showBriefNote("开始分析 ${video.name}…")
        showAnalysisProgress(0, 0)
        recorderScope.launch {
            val result = analyzer.analyze(video, fullLineup = true)
            offlineAnalyzer = null
            if (result != null) {
                // JSON 与 MP4 同目录（公共 Movies/LoyShowdown/ 或回退私有目录），可经 adb/文件管理导出
                showBriefNote("分析完成：${result.name} · ${result.parentFile?.absolutePath}")
                notifyAnalysisFinished(true, "${result.name} 已保存到 ${result.parentFile?.name} 目录")
            } else {
                showBriefNote("分析失败：${video.name}")
                notifyAnalysisFinished(false, "${video.name} 分析失败，部分结果见 .partial.json")
            }
        }
    }

    private fun dpPx(v: Int): Int = (v * resources.displayMetrics.density).toInt()

    /**
     * 帧差指纹（dHash，对齐旧版）：缩至 9×8 灰度后比较每行相邻像素亮度得 64bit。
     * 抗压缩/微噪声的粗粒度画面变化检测；失败返回 null（放行不去重）。
     */
    private fun frameDiffHash(bitmap: Bitmap): Long? = runCatching {
        val small = Bitmap.createScaledBitmap(bitmap, 9, 8, true)
        val px = IntArray(9 * 8)
        small.getPixels(px, 0, 9, 0, 0, 9, 8)
        var hash = 0L
        for (row in 0 until 8) {
            for (col in 0 until 8) {
                val l = lumaOf(px[row * 9 + col])
                val r = lumaOf(px[row * 9 + col + 1])
                hash = (hash shl 1) or (if (l > r) 1L else 0L)
            }
        }
        small.recycle()
        hash
    }.getOrNull()

    /** ITU-R 601 亮度。 */
    private fun lumaOf(c: Int): Int =
        (c shr 16 and 0xFF) * 299 / 1000 + (c shr 8 and 0xFF) * 587 / 1000 + (c and 0xFF) * 114 / 1000

    // ── 截图处理 ──────────────────────────────────────────────

    private fun handleScreenshot(bitmap: Bitmap) {
        val isAuto = captureSourceIsAuto
        captureSourceIsAuto = false
        // 性能优化（2026-08-27）：不再 PNG 落盘后由 ViewModel decodeFile 重解码
        //（全屏 PNG 压缩+解码合计数百 ms），直接把 Bitmap 传给识别管线，
        // 验证模式样本落盘改由 VM 的 exportRecogVerify 按需负责。
        android.util.Log.i("LoyFloating", "handleScreenshot: isAuto=$isAuto ${bitmap.width}x${bitmap.height} callback=${if (isAuto) "auto" else "manual"}")
        // ADR-181 P1：帧已抓取（此刻截图是干净的游戏画面）→ 立即用协议名单秒出首发面板；
        // 后续识别结果会更新同一面板补形态（协议只有昵称，形态靠视觉）。
        pendingProtocolLineup?.let { pending ->
            pendingProtocolLineup = null
            protocolPanelFallback.removeCallbacksAndMessages(null)
            showLineupPanel(buildProtocolLineupPayload(pending))
        }
        // 省一次完整 OCR+头像匹配，也降低游戏侧反作弊触发概率。
        if (!isAuto && battleOverlayWindow?.isShown == true) {
            val h = frameDiffHash(bitmap)
            if (h != null) {
                if (h == lastManualBattleFrameHash) {
                    android.util.Log.i("LoyFloating", "handleScreenshot: 画面未变化，跳过重复识别")
                    showBriefNote("画面未变化，跳过重复识别")
                    return
                }
                lastManualBattleFrameHash = h
            }
        }
        if (isAuto) {
            // 实时性 v2：自动帧先过哨兵（纯像素签名），无变化零识别成本；
            // 有变化才转发识别级（coarse OCR → 投票 → 精细识别）
            processAutoFrameBySentinel(bitmap)
        } else {
            // 2026-08-30「识别中」反馈延后到干净帧拿到之后：此前在截图前弹
            // 「识别中」大面板，会被 MediaProjection/无障碍截屏连面板一起截进
            // 识别图，覆盖左右标定区 → 首发识别永远污染读错。现改为拿帧后仅弹
            // 轻提示（对局「识别战场中…」/ 首发「识别中…」），结果面板由识别
            // 完成后的 showLineupPanel（MainActivity uiState.collect）弹出。
            if (battleOverlayWindow?.isShown == true || inBattleHint) {
                showBriefNote("识别战场中…")
            } else {
                showBriefNote("识别中…")
            }
            onScreenshotCaptured?.invoke(bitmap)
        }
    }
}
