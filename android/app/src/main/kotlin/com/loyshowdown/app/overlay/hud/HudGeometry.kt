package com.loyshowdown.app.overlay.hud

/**
 * 悬浮助手 C 形态（HUD）几何解算 —— **纯 Kotlin，零 Android 依赖**，与
 * `tools/hud_anchor_check.py` 同一套公式（契约 `docs/契约_悬浮助手C_HUD_v1.md` §3.2）。
 *
 * 为什么不用 `android.graphics.RectF`：本文件要能被纯 JVM 单测直接跑到真实断言
 * （工程开了 `returnDefaultValues`，Android 桩类型在单测里恒为 0）；渲染侧再用
 * `toRectF()` 扩展转过去。这样 Python 机检 / Kotlin 解算 / 渲染三处只有一套算术。
 *
 * 职责边界：
 * - 只做「锚 + 位移 → 像素矩形」的算术，不读配置、不碰 WindowManager、不决定显隐；
 * - 标定锚点矩形由调用方（`RegionConfigLoader`）传入，本类不认识资产文件；
 * - 唯一公式：`k = 短边 / 1080`，`side=right → x = anchor.right + dx*k`，
 *   `side=left → x = anchor.left − dx*k − w*k`，纵向 `y = anchor.top + dy*k`。
 *
 * ✅ L1-003（几何是纯函数，不含业务判断）、L1-016（公式单点，Python/Kotlin 对拍）、L2-004（可单测）
 */
object HudGeometry {

    /** 设计空间短边（= `regions_mobile_2_17` 家族高度；契约 §3.2）。 */
    const val DESIGN_H = 1080f

    /** [separate] 的最大下推步数（块数 ≤ 8，超出即视为无法分离，不死循环）。 */
    private const val MAX_SEPARATE_STEPS = 12

    /** 像素矩形（左上 + 宽高，float 精度；与 Python 侧输出同口径）。
     *  [gravityEnd]：width<=0（窗口自适应）时，`left` 语义 = 期望**右缘** x（窗口 gravity END）；
     *  false = `left` 即左缘（gravity START，内容自然向右长）。 */
    data class Rect(
        val left: Float,
        val top: Float,
        val width: Float,
        val height: Float,
        val gravityEnd: Boolean = true,
    ) {
        val right: Float get() = left + width
        val bottom: Float get() = top + height
    }

    /**
     * 标定锚点（像素矩形 + 倾斜角）。
     *
     * @property rotationDeg 标定 `rotation`（度，顺时针为正，与 `RegionConfigLoader.toCalibRect` 同口径）；
     *   技能栏/待出战列是**倾斜**的（−5° ~ −21°，实测 27 个区域带旋转），
     *   `left/top/width/height` 是**未旋转**矩形的值，界面渲染须按本角度旋转内容。
     */
    data class AnchorRect(
        val left: Float,
        val top: Float,
        val width: Float,
        val height: Float,
        val rotationDeg: Float = 0f,
    ) {
        val right: Float get() = left + width
        val bottom: Float get() = top + height
    }

    /**
     * 解算结果：窗口矩形（AABB，轴对齐）+ 内容应旋转的角度。
     *
     * Android 的 overlay 窗口不能旋转（窗口恒轴对齐）⇒ 窗口取外接矩形，
     * 内容用 `Modifier.rotate(rotationDeg)` 画进去，视觉上才贴合倾斜的技能卡。
     *
     * [contentWidth]/[contentHeight]：`each` 模式下**未旋转的内容尺寸**（=锚矩形±inset），
     * 渲染层用它定字号/条高（窗口是外接矩形，直接用窗口高会把字撑大/裁切）。
     */
    data class Placement(
        val rect: Rect,
        val rotationDeg: Float = 0f,
        val contentWidth: Float = 0f,
        val contentHeight: Float = 0f,
    )

    /** 屏幕尺寸 + 安全区（横屏）。`safe*` 为系统栏/刘海/手势区内缩后的像素值。 */
    data class Screen(
        val width: Int,
        val height: Int,
        val safeLeft: Int = 0,
        val safeTop: Int = 0,
        val safeRight: Int = 0,
        val safeBottom: Int = 0,
    ) {
        /** 缩放系数 k（短边基准）。 */
        val scale: Float get() = minOf(width, height).toFloat() / DESIGN_H
        val isLandscape: Boolean get() = width >= height
        val safeRect: Rect
            get() = Rect(
                safeLeft.toFloat(), safeTop.toFloat(),
                (width - safeLeft - safeRight).toFloat(),
                (height - safeTop - safeBottom).toFloat(),
            )
    }

    /** 锚定方式（与布局文件 `anchor.side` 对应）。 */
    enum class Side {
        LEFT,
        RIGHT,

        /**
         * 右缘对齐（同行敌方技能池口径，C0715i.d 反编译 2026-11-10）：
         * **块右缘 = 锚右缘**（`left = a.right − w + dx·k`，dx=0 即严丝合缝），
         * 纵向以**锚下缘**为基准（`top = a.bottom + dy·k`）——池挂在血条下方。
         */
        RIGHT_EDGE,
    }

    /**
     * 块规格（与 `assets/config/hud_layout_android.json` 一一对应）。
     *
     * @property id 块 id（`ally_pills` / `damage_chips` …）
     * @property anchorRegion 锚点标定区域 id
     * @property side `RIGHT` = 贴锚点右缘向右排；`LEFT` = 贴锚点左缘向左排（`dx` 恒为正=离开锚点）
     * @property dx/dy 位移（设计空间 px）
     * @property absCx/absCy 绝对位（屏宽/高比例，中心对齐），与 `anchorRegion` 二选一
     * @property eachTemplate 非空 = 每命中一个区域产出一个实例块（逐技能 chips，`skill_{n}_damage`）
     * @property width/height 块尺寸（设计空间 px）
     * @property inset 外扩/内缩（设计空间 px，负数=收缩）
     * @property touch 是否可点（决定窗口 flags；见契约 §7.1）
     */
    data class Block(
        val id: String,
        val anchorRegion: String? = null,
        val side: Side = Side.LEFT,
        val dx: Float = 0f,
        val dy: Float = 0f,
        val absCx: Float? = null,
        val absCy: Float? = null,
        val eachTemplate: String? = null,
        val width: Int = 0,
        val height: Int = 0,
        val inset: Float = 0f,
        val touch: Boolean = false,
    )

    /**
     * 解算单个块。
     *
     * @param anchorLookup 标定区域 id → 像素矩形；null = 该区域缺失
     * @return 空列表 = 不渲染（锚缺失 / `each` 无命中 / 竖屏），调用方按 L1-019 处理
     */
    fun resolve(block: Block, screen: Screen, anchorLookup: (String) -> AnchorRect?): List<Placement> {
        if (!screen.isLandscape) return emptyList()   // 竖屏无标定空间：不渲染（契约 §3.3）
        val k = screen.scale
        val w = block.width * k
        val h = block.height * k

        block.eachTemplate?.let { template ->
            val out = ArrayList<Placement>()
            var n = 1
            while (n <= MAX_EACH_INSTANCES) {
                val a = anchorLookup(template.replace("{n}", n.toString())) ?: break
                // 内容矩形（锚 ± inset）＝**旋转前的内容尺寸**；窗口取内容绕中心旋转 θ 后的
                // **轴对齐外接矩形**（2026-11-10 实机：旧版窗口=未旋转矩形，倾斜技能卡上的
                // 内容 rotate 后四角出窗被裁）。外接矩形居中于锚中心。
                val cw = a.width + 2 * block.inset * k
                val ch = a.height + 2 * block.inset * k
                val rad = Math.toRadians(a.rotationDeg.toDouble())
                val absC = kotlin.math.abs(kotlin.math.sin(rad)).toFloat()
                val absS = kotlin.math.abs(kotlin.math.cos(rad)).toFloat()
                val outerW = cw * absS + ch * absC
                val outerH = cw * absC + ch * absS
                val cx = a.left + a.width / 2f
                val cy = a.top + a.height / 2f
                out += Placement(
                    clamp(
                        Rect(cx - outerW / 2f, cy - outerH / 2f, outerW, outerH),
                        screen,
                    ),
                    a.rotationDeg,
                    // 内容实际可用尺寸（未旋转），渲染层据此定字号/条高
                    contentWidth = cw,
                    contentHeight = ch,
                )
                n += 1
            }
            return out
        }

        val cx = block.absCx
        val cy = block.absCy
        if (cx != null && cy != null) {
            val left = cx * screen.width - w / 2f
            val top = cy * screen.height - h / 2f
            return listOf(Placement(clamp(Rect(left, top, w, h), screen)))
        }

        val rid = block.anchorRegion ?: return emptyList()
        val a = anchorLookup(rid) ?: return emptyList()
        // R6c/R8（用户判据「不要限制条的宽度，自然宽度就好」+「我方=生命格右缘基准 /
        // 敌方=头像区右缘右对齐」）：width==0 = **窗口自适应内容**（WRAP_CONTENT）。
        // side=RIGHT_EDGE → gravity END（rect.left = 期望右缘 x，如敌方贴头像区右缘）；
        // side=RIGHT      → gravity START（rect.left = 期望左缘 x，如我方从生命格右缘向右自然长）。
        if (block.width == 0 || block.height == 0) {
            // R8b：wrap 窗一律从锚**顶部**起排（top = a.top + dy），垂直位置与固定窗同语义；
            // 水平锚定：RIGHT_EDGE → gravity END（左 = 期望右缘 x，敌方贴头像区右缘）；
            // RIGHT → gravity START（左 = 锚右缘 + dx，我方从生命格右缘向右自然长）。
            return when (block.side) {
                Side.RIGHT_EDGE -> listOf(
                    Placement(
                        Rect(
                            left = a.right - block.dx * k, top = a.top + block.dy * k,
                            width = -2f, height = -2f, gravityEnd = true,
                        ),
                    ),
                )
                Side.RIGHT -> listOf(
                    Placement(
                        Rect(
                            left = a.right + block.dx * k, top = a.top + block.dy * k,
                            width = -2f, height = -2f, gravityEnd = false,
                        ),
                    ),
                )
                else -> listOf(
                    Placement(
                        Rect(
                            left = a.left - block.dx * k, top = a.top + block.dy * k,
                            width = -2f, height = -2f, gravityEnd = false,
                        ),
                    ),
                )
            }
        }
        val left = when (block.side) {
            Side.RIGHT -> a.right + block.dx * k
            Side.LEFT -> a.left - block.dx * k - w
            Side.RIGHT_EDGE -> a.right - w + block.dx * k
        }
        val top = when (block.side) {
            Side.RIGHT_EDGE -> a.bottom + block.dy * k   // 挂锚下缘（池在血条下方）
            else -> a.top + block.dy * k
        }
        return listOf(Placement(clamp(Rect(left, top, w, h), screen)))
    }

    /** `each` 模式实例上限（技能最多 7 个；防模板拼错导致死循环）。 */
    private const val MAX_EACH_INSTANCES = 9

    /** 钳进安全区（永不半屏渲染；与 `hud_anchor_check.py` 同口径）。 */
    fun clamp(rect: Rect, screen: Screen): Rect {
        val safe = screen.safeRect
        val maxLeft = (safe.right - rect.width).coerceAtLeast(safe.left)
        val maxTop = (safe.bottom - rect.height).coerceAtLeast(safe.top)
        val l = rect.left.coerceIn(safe.left, maxLeft)
        val t = rect.top.coerceIn(safe.top, maxTop)
        return Rect(l, t, rect.width, rect.height)
    }

    /** 两矩形是否相交（遮挡自检 / 可点窗吞操作排查用）。 */
    fun intersects(a: Rect, b: Rect): Boolean {
        val ox = minOf(a.right, b.right) - maxOf(a.left, b.left)
        val oy = minOf(a.bottom, b.bottom) - maxOf(a.top, b.top)
        return ox > 0f && oy > 0f
    }

    /** 两矩形最短分离距离（px；相交返回 0）。与 `tools/hud_anchor_check.py::gap_px` 同口径。 */
    fun gap(a: Rect, b: Rect): Float {
        val dx = maxOf(b.left - a.right, a.left - b.right, 0f)
        val dy = maxOf(b.top - a.bottom, a.top - b.bottom, 0f)
        return kotlin.math.hypot(dx, dy)
    }

    /** [a] 与 [b] 的间距是否小于 [gapPx]（相交也算"太近"）。 */
    fun tooClose(a: Rect, b: Rect, gapPx: Float): Boolean =
        intersects(a, Rect(b.left - gapPx, b.top - gapPx, b.width + 2 * gapPx, b.height + 2 * gapPx))

    /**
     * 块间距解算：把 [rect] **整体下推**，直到与 [taken] 里每一块的间距都 ≥ [gapPx]。
     *
     * 为什么下推而不是上推/缩放：
     * - 块的锚点是游戏 UI 元素的**缝隙**（契约 §3.1），下推只在缝隙内部挪动，方向单一可预测；
     * - 缩放会破坏「字号固定、块尺寸固定」纪律（契约 §2.0.1 尺寸纪律 1/2）；
     * - 上推会撞上游戏自己的血条/头像（保护区），下推撞的是空白。
     *
     * [gapPx] 由调用方给（= `Tokens.Spacing.S6` × density，用户 2026-11-10 判据 6dp）：
     * 本类是纯 Kotlin（无 Android/tokens 依赖），视觉量一律外部注入，不在此硬编码。
     *
     * 终止性：每次下推的量严格为正（`newTop = 冲突块下缘 + gap`），到屏底后 [clamp] 会把它钉住，
     * 此时 top 不再增加 ⇒ 直接返回当前值（接受"最近可行位置"，绝不死循环）。
     *
     * @param taken 本拍**已放下**的块矩形（按布局文件顺序累积）
     * @return 下推后的矩形；`taken` 为空或本就够远时原样返回
     */
    fun separate(rect: Rect, taken: List<Rect>, gapPx: Float, screen: Screen): Rect {
        if (taken.isEmpty() || gapPx < 0f) return rect
        var cur = rect
        var steps = 0
        while (steps++ < MAX_SEPARATE_STEPS) {
            // 取所有冲突块里**最低**的下缘：一次推过它们全部，避免逐个挪导致的位置抖动
            val conflictBottom = taken
                .filter { tooClose(cur, it, gapPx) }
                .maxOfOrNull { it.bottom } ?: return cur
            val pushed = clamp(cur.copy(top = conflictBottom + gapPx), screen)
            if (pushed.top <= cur.top + 0.5f) return cur   // 已到屏底：推不动了
            cur = pushed
        }
        return cur
    }

    /** 面积占比（%，用于 8% 遮挡预算自检）。 */
    fun areaPct(rect: Rect, screen: Screen): Float =
        rect.width * rect.height / (screen.width.toFloat() * screen.height.toFloat()) * 100f
}
