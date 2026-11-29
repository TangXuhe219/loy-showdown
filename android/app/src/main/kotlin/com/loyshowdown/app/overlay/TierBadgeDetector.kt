package com.loyshowdown.app.overlay

import android.content.Context
import android.graphics.Bitmap
import android.graphics.Color
import android.util.Log
import java.io.File
import java.io.FileOutputStream
import java.text.SimpleDateFormat
import java.util.Date
import java.util.Locale

/**
 * 首发界面**段位徽章**识别（2026-11-03 用户口径 + 实拍标定）。
 *
 * ## 为什么要做（用户原话）
 * 「目前我打的都是大师以下的对局……要找到办法能够判断分段。每个赛季的段位图标都会变化，
 * 但有一样不会变：不同分段的**图标颜色**」「游戏我方和敌方的段位不一定一样」
 * 「最好能在首发的面板上呈现识别的结果，这样我可以肉眼验证」。
 *
 * ## 为什么不能靠协议
 * 协议里的段位信息只有 `0x132c` 结算帧的 `MatchSuccInfo.f5`（段位星，ADR-091），
 * **要打到结算才有**，首发界面拿不到；且 PVP 闸之外的局没有该块。
 * 因此首发面板这一拍只能走**截图 + 颜色判定**，协议星数留作赛后对账/校准样本。
 *
 * ## 判定机制（实拍标定，2026-11-03 五张截图）
 * 1. **定位**：徽章固定在顶部条两侧，实测（2670×1200）中心 ≈ (0.3510W, 0.0783H) /
 *    (0.6450W, 0.0783H)。裁剪框按屏幕相对坐标给足余量，再靠徽章自带特征精定位；
 * 2. **精定位**：徽章下部有一枚**金色罗马数字环**（与段位无关、恒为金色）——
 *    取裁剪框内最大的金色连通块，其外接矩形即数字环 ⇒ 环心/半径可靠；
 * 3. **档位色**：取数字环**正上方**的盾牌内腔像素，剔除黑描边（V 低）、白图形（S 低）、
 *    金色环（H 28~60 且 S 高），取中位 RGB → HSV 判档；
 * 4. **小级**：数字环内部金条按 x 聚类计数 → Ⅰ/Ⅱ/Ⅲ/Ⅳ（实拍 4/4 命中：1,2,3,3）。
 *
 * ## 颜色表（徽章实测 + 赛季奖励文字色对照）
 * | 档位 | 文字色（奖励页） | 阈值 |
 * |---|---|---|
 * | 见习决斗家 | #8B7B6E 灰 | S < 22%（徽章实测 S=18） |
 * | 初级决斗家 | #6F9E35 绿 | H 95~150（徽章实测 H=115.5） |
 * | 中级决斗家 | #62A5C4 蓝 | H 185~230 |
 * | 高级决斗家 | #8F6FEE 紫 | H 235~295 |
 * | 特级决斗家 | #C7743A 橙 | H 8~35 |
 * | 首席决斗家 | #B65650 红 | H ≤8 或 ≥340 |
 * | 大师决斗家 | #C5A858 金 | H 38~75 且 S 高 |
 *
 * **只标定了「灰/绿」两档**（用户当前段位）；其余档位的色相区间取自赛季奖励页的**文字色**，
 * 徽章配色与文字配色未必逐度一致（绿的文字 H=86 / 徽章 H=115.5 已出现 +29 偏移），
 * 故非标定档一律给 `confidence=0.5` 并标「未校准」——**不假装确定**（L1-019）。
 * 每一局的徽章裁剪图与色值都会落盘（`filesDir/tier_samples/`），
 * 用户肉眼纠正一次即得一条标注，攒够即可把阈值收敛成标定值。
 */
object TierBadgeDetector {

    private const val TAG = "LoyTierBadge"

    /** 徽章中心（屏幕宽/高占比），实拍 2670×1200 标定。 */
    private const val LEFT_CX = 0.3510f
    private const val RIGHT_CX = 0.6450f
    private const val BADGE_CY = 0.0783f
    /** 裁剪半宽/半高（占比）：盾牌本体约 0.024W×0.078H，给到 2 倍余量供金环定位。 */
    private const val HALF_W = 0.0300f
    private const val HALF_H = 0.0520f
    /** 分析前把裁剪图放大到该高度，让数字环内的金条（3~6px）可分辨。 */
    private const val WORK_HEIGHT = 360

    /** 单侧识别结果。 */
    data class Badge(
        /** "my" / "enemy" */
        val side: String,
        /** gray/green/blue/purple/orange/red/gold/unknown */
        val familyKey: String,
        val familyLabel: String,
        /** 小级 1..4（Ⅰ..Ⅳ）；null = 没数出来（不猜）。 */
        val subLevel: Int?,
        val hue: Int,
        val satPercent: Int,
        val rgbHex: String,
        /** 0.9 = 灰/绿（实拍标定）；0.5 = 其余档位（仅文字色推得，未校准）；0 = 无法判定。 */
        val confidence: Double,
        /** 裁剪图落盘路径（面板直接显示，供肉眼验证）；null = 未落盘。 */
        val cropPath: String?,
    ) {
        val displayLabel: String
            get() = when {
                familyKey == "unknown" -> "段位未知"
                subLevel != null -> "$familyLabel ${roman(subLevel)}"
                else -> familyLabel
            }

        fun toJson(): org.json.JSONObject = org.json.JSONObject().apply {
            put("side", side)
            put("family", familyKey)
            put("label", familyLabel)
            put("subLevel", subLevel ?: 0)
            put("display", displayLabel)
            put("hue", hue)
            put("sat", satPercent)
            put("rgb", rgbHex)
            put("confidence", confidence)
            put("calibrated", confidence >= 0.9)
            put("cropPath", cropPath ?: "")
        }
    }

    data class Result(
        val my: Badge?,
        val enemy: Badge?,
        /** screenshot / none（无截屏权限或非首发场景） */
        val source: String,
        val note: String = "",
    ) {
        fun toJson(): org.json.JSONObject = org.json.JSONObject().apply {
            put("source", source)
            put("note", note)
            my?.let { put("my", it.toJson()) }
            enemy?.let { put("enemy", it.toJson()) }
        }
    }

    fun roman(n: Int): String = when (n) {
        1 -> "Ⅰ"; 2 -> "Ⅱ"; 3 -> "Ⅲ"; 4 -> "Ⅳ"; else -> n.toString()
    }

    /**
     * 从**首发整屏截图**识别双方段位。
     *
     * 必须在 IO 线程调用（逐像素扫描 + 缩放）。异常不外抛：任何一步失败都退化为
     * `source=none` + note，面板显示「段位未识别」，绝不阻塞首发面板（面板是主路径）。
     */
    fun detect(context: Context, bitmap: Bitmap, epoch: Long): Result {
        val w = bitmap.width
        val h = bitmap.height
        if (w < 800 || h < 400) return Result(null, null, "none", "截图尺寸异常 ${w}x$h")
        val cropDir = File(context.filesDir, "tier_samples").apply { mkdirs() }
        val stamp = SimpleDateFormat("yyyyMMdd-HHmmss", Locale.US).format(Date())
        val my = analyzeSide(bitmap, LEFT_CX, cropDir, "$stamp-e$epoch-my")
        val enemy = analyzeSide(bitmap, RIGHT_CX, cropDir, "$stamp-e$epoch-enemy")
        if (my == null && enemy == null) {
            return Result(null, null, "none", "徽章未定位（金环未找到）")
        }
        appendIndex(cropDir, epoch, my, enemy)
        Log.i(
            TAG,
            "段位识别: 我方=${my?.displayLabel}(${my?.rgbHex} H${my?.hue} S${my?.satPercent}%) " +
                "敌方=${enemy?.displayLabel}(${enemy?.rgbHex} H${enemy?.hue} S${enemy?.satPercent}%)",
        )
        return Result(my, enemy, "screenshot")
    }

    /** 单侧：裁剪 → 放大 → 金环定位 → 取色判档 → 数小级 → 落盘。 */
    private fun analyzeSide(src: Bitmap, centerXRel: Float, dir: File, name: String): Badge? {
        val cw = (src.width * HALF_W).toInt().coerceAtLeast(16)
        val ch = (src.height * HALF_H).toInt().coerceAtLeast(16)
        val cx = (src.width * centerXRel).toInt()
        val cy = (src.height * BADGE_CY).toInt()
        val x0 = (cx - cw).coerceIn(0, src.width - 1)
        val y0 = (cy - ch).coerceIn(0, src.height - 1)
        val x1 = (cx + cw).coerceIn(x0 + 1, src.width)
        val y1 = (cy + ch).coerceIn(y0 + 1, src.height)
        val crop = runCatching { Bitmap.createBitmap(src, x0, y0, x1 - x0, y1 - y0) }
            .getOrNull() ?: return null
        val scale = WORK_HEIGHT.toFloat() / crop.height
        val work = Bitmap.createScaledBitmap(
            crop,
            (crop.width * scale).toInt().coerceAtLeast(1),
            WORK_HEIGHT,
            true,
        )
        val w = work.width
        val h = work.height
        val px = IntArray(w * h)
        work.getPixels(px, 0, w, 0, 0, w, h)

        // ── ① 金色掩码（数字环 + 小级金条 + 可能的金色描边）──
        val gold = BooleanArray(px.size)
        for (i in px.indices) {
            val c = px[i]
            val hsv = FloatArray(3)
            Color.colorToHSV(c, hsv)
            gold[i] = hsv[0] in 28f..60f && hsv[1] > 0.45f && hsv[2] > 0.55f
        }
        // ── ② 最大金色连通块 = 数字环（4 邻域；用显式栈避免递归溢出）──
        val seen = BooleanArray(px.size)
        val stack = IntArray(px.size)
        var bestStart = -1
        var bestSize = 0
        for (i in px.indices) {
            if (!gold[i] || seen[i]) continue
            var sp = 0
            stack[sp++] = i
            seen[i] = true
            var size = 0
            var minX = w; var maxX = -1; var minY = h; var maxY = -1
            while (sp > 0) {
                val cur = stack[--sp]
                size++
                val cxx = cur % w
                val cyy = cur / w
                if (cxx < minX) minX = cxx
                if (cxx > maxX) maxX = cxx
                if (cyy < minY) minY = cyy
                if (cyy > maxY) maxY = cyy
                if (cxx > 0 && gold[cur - 1] && !seen[cur - 1]) { seen[cur - 1] = true; stack[sp++] = cur - 1 }
                if (cxx < w - 1 && gold[cur + 1] && !seen[cur + 1]) { seen[cur + 1] = true; stack[sp++] = cur + 1 }
                if (cyy > 0 && gold[cur - w] && !seen[cur - w]) { seen[cur - w] = true; stack[sp++] = cur - w }
                if (cyy < h - 1 && gold[cur + w] && !seen[cur + w]) { seen[cur + w] = true; stack[sp++] = cur + w }
            }
            if (size > bestSize) { bestSize = size; bestStart = i }
        }
        if (bestStart < 0) return null
        // 环的外接矩形（重扫一次该连通块）
        var minX = w; var maxX = -1; var minY = h; var maxY = -1
        seen.fill(false)
        var sp = 0
        stack[sp++] = bestStart
        seen[bestStart] = true
        while (sp > 0) {
            val cur = stack[--sp]
            val cxx = cur % w
            val cyy = cur / w
            if (cxx < minX) minX = cxx
            if (cxx > maxX) maxX = cxx
            if (cyy < minY) minY = cyy
            if (cyy > maxY) maxY = cyy
            if (cxx > 0 && gold[cur - 1] && !seen[cur - 1]) { seen[cur - 1] = true; stack[sp++] = cur - 1 }
            if (cxx < w - 1 && gold[cur + 1] && !seen[cur + 1]) { seen[cur + 1] = true; stack[sp++] = cur + 1 }
            if (cyy > 0 && gold[cur - w] && !seen[cur - w]) { seen[cur - w] = true; stack[sp++] = cur - w }
            if (cyy < h - 1 && gold[cur + w] && !seen[cur + w]) { seen[cur + w] = true; stack[sp++] = cur + w }
        }
        val ringCx = (minX + maxX) / 2f
        val ringCy = (minY + maxY) / 2f
        val ringR = ((maxX - minX) + (maxY - minY)) / 4f
        if (ringR < 4f) return null

        // ── ③ 盾牌内腔取色（环正上方）：剔除黑描边/白图形/金环 ──
        val sx0 = (ringCx - ringR * 0.78f).toInt().coerceIn(0, w - 1)
        val sx1 = (ringCx + ringR * 0.78f).toInt().coerceIn(sx0 + 1, w)
        val sy0 = (ringCy - ringR * 2.30f).toInt().coerceIn(0, h - 1)
        val sy1 = (ringCy - ringR * 0.65f).toInt().coerceIn(sy0 + 1, h)
        val rs = ArrayList<Int>(2048)
        val gs = ArrayList<Int>(2048)
        val bs = ArrayList<Int>(2048)
        val hues = ArrayList<Float>(2048)
        val sats = ArrayList<Float>(2048)
        for (y in sy0 until sy1) {
            for (x in sx0 until sx1) {
                val c = px[y * w + x]
                val hsv = FloatArray(3)
                Color.colorToHSV(c, hsv)
                val hh = hsv[0]; val ss = hsv[1]; val vv = hsv[2]
                if (vv < 0.30f) continue          // 黑描边
                if (ss < 0.15f) continue          // 白色图形
                if (hh in 28f..60f && ss > 0.8f && vv > 0.6f) continue // 金环/金饰
                rs.add(Color.red(c)); gs.add(Color.green(c)); bs.add(Color.blue(c))
                hues.add(hh); sats.add(ss)
            }
        }
        if (rs.size < 60) {
            // 内腔样本太少 ⇒ 定位偏了；仍落盘裁剪图供人工看，但结论 = 未知（不猜）。
            return Badge(name.substringAfterLast('-'), "unknown", "段位未知", null, 0, 0, "--", 0.0,
                saveCrop(dir, name, crop)?.absolutePath)
        }
        rs.sort(); gs.sort(); bs.sort()
        val mr = rs[rs.size / 2]; val mg = gs[gs.size / 2]; val mb = bs[bs.size / 2]
        val medianColor = Color.rgb(mr, mg, mb)
        val mHsv = FloatArray(3)
        Color.colorToHSV(medianColor, mHsv)
        val (family, conf) = classify(mHsv[0], mHsv[1])

        // ── ④ 小级：环内金色按列聚类计数（Ⅰ~Ⅳ）──
        var bars = 0
        var prevX = Int.MIN_VALUE
        val innerR2 = (ringR * 0.58f).let { it * it }
        for (y in (ringCy - ringR).toInt().coerceAtLeast(0)..(ringCy + ringR).toInt().coerceAtMost(h - 1)) {
            for (x in (ringCx - ringR).toInt().coerceAtLeast(0)..(ringCx + ringR).toInt().coerceAtMost(w - 1)) {
                if (!gold[y * w + x]) continue
                val dx = x - ringCx; val dy = y - ringCy
                if (dx * dx + dy * dy >= innerR2) continue
                if (x - prevX > 2) bars++
                prevX = x
            }
        }
        val sub = bars.takeIf { it in 1..4 }
        return Badge(
            side = name.substringAfterLast('-'),
            familyKey = family.first,
            familyLabel = family.second,
            subLevel = sub,
            hue = mHsv[0].toInt(),
            satPercent = (mHsv[1] * 100).toInt(),
            rgbHex = String.format("#%02X%02X%02X", mr, mg, mb),
            confidence = conf,
            cropPath = saveCrop(dir, name, crop)?.absolutePath,
        )
    }

    /** HSV → 档位。灰/绿为实拍标定（0.9），其余由奖励页文字色推得（0.5，未校准）。 */
    private fun classify(hue: Float, sat: Float): Pair<Pair<String, String>, Double> {
        val gray = Pair("gray", "见习决斗家") to 0.9
        val green = Pair("green", "初级决斗家") to 0.9
        val blue = Pair("blue", "中级决斗家") to 0.5
        val purple = Pair("purple", "高级决斗家") to 0.5
        val orange = Pair("orange", "特级决斗家") to 0.5
        val red = Pair("red", "首席决斗家") to 0.5
        val goldF = Pair("gold", "大师决斗家") to 0.5
        val unknown = Pair("unknown", "段位未知") to 0.0
        // 灰色判据优先：低饱和时色相不可靠（实拍见习 S=18%）。
        if (sat < 0.22f) return gray
        return when {
            hue in 95f..150f -> green
            hue in 185f..232f -> blue
            hue in 235f..300f -> purple
            hue in 8f..35f -> orange
            hue >= 340f || hue <= 8f -> red
            hue in 38f..75f -> goldF
            else -> unknown
        }
    }

    private fun saveCrop(dir: File, name: String, bmp: Bitmap): File? = runCatching {
        val f = File(dir, "$name.png")
        FileOutputStream(f).use { bmp.compress(Bitmap.CompressFormat.PNG, 90, it) }
        f
    }.getOrNull()

    /** 追加一条样本索引（供后续标定/对账：色值 + 判定 + 裁剪图文件名）。 */
    private fun appendIndex(dir: File, epoch: Long, my: Badge?, enemy: Badge?) = runCatching {
        val rec = org.json.JSONObject().apply {
            put("at", System.currentTimeMillis())
            put("epoch", epoch)
            my?.let { put("my", it.toJson()) }
            enemy?.let { put("enemy", it.toJson()) }
        }
        File(dir, "index.jsonl").appendText(rec.toString() + "\n")
    }.getOrNull()
}
