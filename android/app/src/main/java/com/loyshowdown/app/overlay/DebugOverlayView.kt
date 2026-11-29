package com.loyshowdown.app.overlay

import android.content.Context
import android.graphics.Canvas
import android.graphics.Color
import android.graphics.DashPathEffect
import android.graphics.Paint
import android.graphics.RectF
import android.util.Log
import android.view.Surface
import android.view.View
import com.loyshowdown.app.service.RegionConfigLoader
import com.loyshowdown.feature.battleui.contract.DebugOverlayData
import kotlin.math.abs

/**
 * Debug overlay view — 在游戏画面上叠加识别区域矩形 + 场景/横幅信息。
 *
 * 防识别污染约定（2026-08-29，真机定位）：截屏截取的是屏幕合成结果，overlay 自身会被
 * 下一帧 OCR 读到。因此本 view **框内不写任何文字**；区域内/上方也不再画 id 标签
 * （标签遮挡标定区域内容已移除，2026-08-29）；文本信息集中为顶部/底部两条**水平居中**
 * 文字，**不带黑色半透明底衬**（底衬遮蔽游戏画面，且中间无标定区域信息，反而干扰识别）。
 *
 * 绘制分层：
 * 1. 当前场景的标定区域：青色半透明填充 + 虚线框，id 在框外上方；横幅区橙色粗框强调；
 * 2. 尚无识别帧时：画全部场景淡灰框做覆盖预览（顶部注明「预览」）；
 * 3. 全局 OCR 文本框：绿色细框（不写字，帮助定位「OCR 在哪里识别出了什么字」）；
 * 4. 顶部信息条：场景/耗时/帧号/数据年龄；底部信息条：区域文本 + 横幅解析事件。均为水平居中、无底衬。
 *
 * 自刷新：250ms 轮询 [DebugOverlayData] 单例重绘，不依赖识别管线回调。
 *
 * 方向自适应：数据一律为「横屏截图归一化比例坐标」。view 横屏时直接铺画；竖屏时按
 * display rotation 旋转映射；rotation 0（未进游戏纯竖屏）画引导提示。
 *
 * 由 FloatingBallService 通过 WindowManager 添加/移除；旋转后由 service 重建窗口
 * （onConfigurationChanged），保证 view 尺寸与屏幕严格一致（框位置严格按屏幕尺寸换算）。
 * 额外加「校验保底」（2026-08-29）：标定截屏以「真实物理全屏（含挖孔）」为基准，故映射基准
 * 亦用 getRealSize() 运行时动态读取；若个别 ROM 仍裁剪 overlay 窗口导致 view 尺寸 ≠ 物理全屏，
 * 则按物理屏换算并抵消视口偏移，避免标定框整体压缩/平移。无硬编码值，适配陌生设备。
 */
class DebugOverlayView(context: Context) : View(context) {

    private val regionFillPaint = Paint().apply {
        style = Paint.Style.FILL
        color = Color.argb(36, 0, 200, 255)
    }

    private val regionBorderPaint = Paint().apply {
        style = Paint.Style.STROKE
        strokeWidth = 2f
        color = Color.argb(190, 0, 200, 255)
        pathEffect = DashPathEffect(floatArrayOf(8f, 4f), 0f)
    }

    /** 无识别帧时的全场景预览框（暗灰）。 */
    private val previewRegionPaint = Paint().apply {
        style = Paint.Style.STROKE
        strokeWidth = 1.5f
        color = Color.argb(110, 180, 180, 180)
    }

    /** 横幅区域强调框（橙色粗实线）。 */
    private val bannerRegionPaint = Paint().apply {
        style = Paint.Style.STROKE
        strokeWidth = 4f
        color = Color.argb(230, 255, 140, 0)
    }

    /** 全局 OCR 文本框（绿色细框；框内不写字防污染）。 */
    private val ocrBoxPaint = Paint().apply {
        style = Paint.Style.STROKE
        strokeWidth = 1.5f
        color = Color.argb(150, 80, 255, 120)
    }

    private val infoPaint = Paint().apply {
        color = Color.argb(230, 255, 200, 0)
        textSize = 30f
        isAntiAlias = true
        isFakeBoldText = true
        textAlign = Paint.Align.CENTER
        setShadowLayer(4f, 2f, 2f, Color.BLACK)
    }

    private val textPaint = Paint().apply {
        color = Color.argb(220, 255, 255, 255)
        textSize = 22f
        isAntiAlias = true
        textAlign = Paint.Align.CENTER
        setShadowLayer(2f, 1f, 1f, Color.BLACK)
    }

    private val bannerPaint = Paint().apply {
        color = Color.argb(220, 255, 150, 50)
        textSize = 22f
        isAntiAlias = true
        textAlign = Paint.Align.CENTER
        setShadowLayer(2f, 1f, 1f, Color.BLACK)
    }

    private val hintPaint = Paint().apply {
        color = Color.argb(220, 255, 255, 255)
        textSize = 38f
        isAntiAlias = true
        textAlign = Paint.Align.CENTER
        setShadowLayer(4f, 2f, 2f, Color.BLACK)
    }

    private val backdropPaint = Paint().apply {
        style = Paint.Style.FILL
        color = Color.argb(130, 0, 0, 0)
    }

    /** 自刷新开关（attach 置 true，detach 置 false）。 */
    private var refreshLoopEnabled = false

    /** view 尺寸与物理全屏不一致时是否已打过补偿日志（仅首告一次，避免每帧刷屏）。 */
    private var mismatchLogged = false

    private val refreshTick = object : Runnable {
        override fun run() {
            if (!refreshLoopEnabled) return
            invalidate()
            postDelayed(this, REFRESH_INTERVAL_MS)
        }
    }

    override fun onAttachedToWindow() {
        super.onAttachedToWindow()
        refreshLoopEnabled = true
        post(refreshTick)
    }

    override fun onDetachedFromWindow() {
        refreshLoopEnabled = false
        removeCallbacks(refreshTick)
        super.onDetachedFromWindow()
    }

    override fun onDraw(canvas: Canvas) {
        super.onDraw(canvas)
        val data = DebugOverlayData

        // 纯竖屏（rotation 0，未进游戏）：画引导提示后返回——此时横屏坐标映射无意义。
        val rotation = displayRotation()
        if (width < height && rotation == Surface.ROTATION_0) {
            canvas.drawRect(0f, height / 2f - 90f, width.toFloat(), height / 2f + 90f, backdropPaint)
            canvas.drawText("Debug Overlay 已开启", width / 2f, height / 2f - 40f, hintPaint)
            canvas.drawText("横屏进入游戏后显示识别区域", width / 2f, height / 2f + 30f, hintPaint)
            return
        }

        // ── 方向映射：横屏截图比例坐标 (u, v) → 本 view 像素 ──
        // 标定截屏以「真实物理全屏（含挖孔）」为基准，故映射基准也用 getRealSize() 运行时动态读取
        // （无硬编码值，适配陌生设备），而非仅依赖 view 宽高；view 宽高仅用于判定横/竖屏方向。
        // 竖屏：横屏内容旋转 90° 显示，横屏 x/y 与竖屏 y/x 互换——横屏宽（长边）对应竖屏高，
        // 横屏高（短边）对应竖屏宽。若真机竖屏显示呈镜像，对调 ROTATION_90 / ROTATION_270 两分支即可。
        val W = width.toFloat()
        val H = height.toFloat()
        val (realW, realH) = realScreenSize()
        val loc = IntArray(2)
        getLocationOnScreen(loc)
        val offLeft = loc[0].toFloat()
        val offTop = loc[1].toFloat()

        // 校验保底：view 尺寸与真实物理全屏不一致（个别 ROM 仍裁剪 overlay 窗口或加偏移）时，
        // 按物理全屏换算并抵消视口偏移，避免标定框整体压缩或平移。仅首告一次。
        if (abs(width - realW) > MISMATCH_TOLERANCE_PX || abs(height - realH) > MISMATCH_TOLERANCE_PX) {
            if (!mismatchLogged) {
                mismatchLogged = true
                Log.w(TAG, "view 尺寸≠物理全屏，已按物理屏补偿：view=${width}x${height}, " +
                    "real=${realW.toInt()}x${realH.toInt()}, offset=(${loc[0]},${loc[1]})")
            }
        }

        fun mapPoint(u: Float, v: Float): Pair<Float, Float> = when {
            W >= H -> Pair(u * realW - offLeft, v * realH - offTop)
            rotation == Surface.ROTATION_90 -> Pair((1f - v) * realW - offLeft, u * realH - offTop)
            else -> Pair(v * realW - offLeft, (1f - u) * realH - offTop)
        }

        fun drawRectRatio(l: Float, t: Float, r: Float, b: Float, fill: Paint?, border: Paint) {
            val (x1, y1) = mapPoint(l, t)
            val (x2, y2) = mapPoint(r, b)
            val rect = RectF(minOf(x1, x2), minOf(y1, y2), maxOf(x1, x2), maxOf(y1, y2))
            fill?.let { canvas.drawRect(rect, it) }
            canvas.drawRect(rect, border)
        }

        /**
         * 带旋转区域绘制：四角映射到像素后用 Path 呈多边形（绕像素中心旋转，
         * 顺时针正角，与标定页 canvas.rotate 语义一致）；rotation=0 退化为水平矩形。
         */
        fun drawRegion(l: Float, t: Float, r: Float, b: Float, rotationDeg: Double, fill: Paint?, border: Paint) {
            val corners = arrayOf(
                floatArrayOf(l, t), floatArrayOf(r, t),
                floatArrayOf(r, b), floatArrayOf(l, b),
            ).map { c -> mapPoint(c[0], c[1]) }
            if (rotationDeg == 0.0) {
                val (x1, y1) = corners[0]
                val (x2, y2) = corners[2]
                val rect = RectF(minOf(x1, x2), minOf(y1, y2), maxOf(x1, x2), maxOf(y1, y2))
                fill?.let { canvas.drawRect(rect, it) }
                canvas.drawRect(rect, border)
                return
            }
            var cx = 0f; var cy = 0f
            for ((x, y) in corners) { cx += x; cy += y }
            cx /= 4f; cy /= 4f
            val theta = Math.toRadians(rotationDeg)
            val cos = Math.cos(theta).toFloat()
            val sin = Math.sin(theta).toFloat()
            val path = android.graphics.Path()
            corners.forEachIndexed { i, (x, y) ->
                val rx = cx + (x - cx) * cos - (y - cy) * sin
                val ry = cy + (x - cx) * sin + (y - cy) * cos
                if (i == 0) path.moveTo(rx, ry) else path.lineTo(rx, ry)
            }
            path.close()
            fill?.let { canvas.drawPath(path, it) }
            canvas.drawPath(path, border)
        }

        val scene = data.sceneType
        // scene 为 Rust 原始值（如 battle_4skills），标定 JSON 的 scene 是映射后值（如 battle）。
        // 比较前先经 RegionConfigLoader.mapSceneType 统一映射，否则当前场景的旋转标定框会被
        // continue 跳过、只剩恒水平的 OCR 文本框（2026-08-29 真机定位）。顶部信息条仍显示原始值。
        val mappedScene = RegionConfigLoader.mapSceneType(scene)

        if (scene.isEmpty() && data.frameCount == 0L) {
            // 尚无识别帧：全场景淡灰预览
            for (region in data.calibrationRegions.values) {
                drawRegion(
                    region.leftRatio.toFloat(), region.topRatio.toFloat(),
                    (region.leftRatio + region.widthRatio).toFloat(),
                    (region.topRatio + region.heightRatio).toFloat(),
                    region.rotation,
                    fill = null, border = previewRegionPaint,
                )
            }
        } else {
            // 只画当前场景（消除「所有场景框同屏」的视觉混淆）
            for (region in data.calibrationRegions.values) {
                if (region.scene != mappedScene) continue
                val l = region.leftRatio.toFloat()
                val t = region.topRatio.toFloat()
                val r = (region.leftRatio + region.widthRatio).toFloat()
                val b = (region.topRatio + region.heightRatio).toFloat()
                drawRegion(l, t, r, b, region.rotation, regionFillPaint, regionBorderPaint)
                if (region.id.contains("skill_banner")) {
                    drawRegion(l, t, r, b, region.rotation, null, bannerRegionPaint)
                }
            }
        }

        // 全局 OCR 文本框（绿色细框；不写字）
        for (box in data.ocrBoxes) {
            drawRectRatio(box.leftRatio, box.topRatio, box.rightRatio, box.bottomRatio, null, ocrBoxPaint)
        }

        // ── 顶部信息条 ──
        val ageMs = if (data.lastTimestamp > 0) System.currentTimeMillis() - data.lastTimestamp else -1
        val infoLine = "场景: ${scene.ifEmpty { "—" }} | ${data.lastElapsedMs}ms | 帧#${data.frameCount}" +
            if (ageMs > STALE_MS) " | ⚠ ${ageMs / 1000}s 无新数据" else ""
        canvas.drawText(infoLine, W / 2f, 44f, infoPaint)
        if (data.calibrationRegions.isEmpty()) {
            canvas.drawText("标定区域未加载", W / 2f, 100f, infoPaint)
        } else if (scene.isEmpty() && data.frameCount == 0L) {
            canvas.drawText("预览全部场景标定框（识别到场景后只显示当前场景）", W / 2f, 100f, infoPaint)
        }

        // ── 底部信息条：区域文本 + 数字匹配 + 横幅解析事件 ──
        val lines = buildList {
            data.bannerEventLines.asReversed().take(2).let { addAll(it) }
            data.digitValues.entries.take(3).forEach { (k, v) -> add("$k=$v") }
            data.myBannerRaw.takeIf { it.isNotBlank() }?.let { add("我横幅: ${it.take(40)}") }
            data.enemyBannerRaw.takeIf { it.isNotBlank() }?.let { add("敌横幅: ${it.take(40)}") }
            data.regionTexts.entries.take(4).forEach { (k, v) ->
                if (k != "my_skill_banner" && k != "enemy_skill_banner") add("$k: ${v.take(24)}")
            }
        }.take(8)
        if (lines.isNotEmpty()) {
            // 水平居中、无黑色半透明底衬（中间无标定区域信息，底衬反而遮蔽画面/干扰识别）。
            val lineH = 28f
            val bottomPad = 24f
            var y = H - bottomPad - (lines.size - 1) * lineH
            for (line in lines) {
                val p = if (line.startsWith("我横幅") || line.startsWith("敌横幅") ||
                    line.contains("换人") || line.contains("使出") || line.contains("特性")
                ) bannerPaint else textPaint
                canvas.drawText(line.take(52), W / 2f, y, p)
                y += lineH
            }
        }
    }

    /** display rotation（兼容低 API；异常兜底 ROTATION_0）。 */
    private fun displayRotation(): Int = try {
        @Suppress("DEPRECATION")
        (context.getSystemService(Context.WINDOW_SERVICE) as android.view.WindowManager)
            .defaultDisplay.rotation
    } catch (_: Exception) {
        Surface.ROTATION_0
    }

    /**
     * 真实物理全屏尺寸（含挖孔，与标定截屏基准一致），运行时动态读取（无硬编码值）。
     * getRealSize() 返回当前方向的像素尺寸；异常兜底为 view 自身尺寸（退化为无补偿）。
     */
    private fun realScreenSize(): Pair<Float, Float> = try {
        @Suppress("DEPRECATION")
        val p = android.graphics.Point()
        (context.getSystemService(Context.WINDOW_SERVICE) as android.view.WindowManager)
            .defaultDisplay.getRealSize(p)
        p.x.toFloat() to p.y.toFloat()
    } catch (_: Exception) {
        width.toFloat() to height.toFloat()
    }

    private companion object {
        /** 自刷新间隔（ms）。 */
        const val REFRESH_INTERVAL_MS = 250L

        /** 数据过期提示阈值（ms）。 */
        const val STALE_MS = 8000L

        /** 日志 tag。 */
        const val TAG = "DebugOverlayView"

        /** view 尺寸与物理全屏判为不一致的容差（px）。 */
        const val MISMATCH_TOLERANCE_PX = 2f
    }
}
