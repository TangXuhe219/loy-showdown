package com.loyshowdown.app.recognition

import android.graphics.Bitmap
import android.graphics.BitmapFactory
import android.util.Log
import com.baidu.paddle.lite.MobileConfig
import com.baidu.paddle.lite.PaddlePredictor
import com.baidu.paddle.lite.PowerMode
import com.baidu.paddle.lite.Tensor
import org.opencv.android.Utils
import org.opencv.core.Core
import org.opencv.core.CvType
import org.opencv.core.Mat
import org.opencv.core.MatOfPoint
import org.opencv.core.MatOfPoint2f
import org.opencv.core.Point
import org.opencv.core.Rect
import org.opencv.core.RotatedRect
import org.opencv.core.Scalar
import org.opencv.core.Size
import org.opencv.imgproc.Imgproc
import java.io.File
import java.io.FileInputStream

/**
 * PaddleLite OCR 工具（原 MethodChannel 处理器，已重构为直接调用）。
 *
 * 实际实现效果：
 * - 用 PaddlePredictor（PaddleLite v2.14-rc）运行 PP-OCRv4 三个 .nb 模型：
 *   det（文本检测）→ cls（方向分类，180° 倒置）→ rec（文本识别）
 * - 图像处理用 OpenCV（findContours 文本框提取 / 透视矫正），两库均已集成
 *
 * 方法：
 * - init(detPath, recPath, clsPath, dictPath, threads) → 加载三个模型 + 词典
 * - recognizeAll(imagePath) → List<OcrBlock{text,left,top,width,height,confidence}>
 * - dispose() → 释放 predictor
 */
class PaddleOcrChannel {
    companion object {
        const val CHANNEL = "loy_showdown/paddle_ocr"
        private const val TAG = "LoyPaddleOcr"

        private const val DET_MAX_SIDE_LEN = 960
        private const val DET_THRESH = 0.3f
        private const val DET_BOX_THRESH = 0.6f
        private const val DET_UNCLIP_RATIO = 1.6f
        private const val CLS_THRESH = 0.9f
        private const val REC_IMAGE_HEIGHT = 48
        private const val NORMALIZE_MEAN = 0.5f
        private const val NORMALIZE_STD = 0.5f
    }

    private var detPredictor: PaddlePredictor? = null
    private var recPredictor: PaddlePredictor? = null
    private var clsPredictor: PaddlePredictor? = null
    private var dict: List<String> = emptyList()
    private var initialized = false
    private var opencvLoaded = false

    /** 加载 OpenCV + 三个模型 + 词典。幂等：重复 init 先释放旧模型。 */
    fun init(detPath: String, recPath: String, clsPath: String, dictPath: String, threads: Int = 2): Boolean {
        ensureOpencvLoaded()
        detPredictor = null; recPredictor = null; clsPredictor = null
        if (!File(detPath).exists() || !File(recPath).exists() || !File(clsPath).exists()) {
            Log.e(TAG, "模型文件缺失: det=${File(detPath).exists()} rec=${File(recPath).exists()} cls=${File(clsPath).exists()}")
            return false
        }
        detPredictor = loadPredictor(detPath, threads)
        recPredictor = loadPredictor(recPath, threads)
        clsPredictor = loadPredictor(clsPath, threads)
        dict = loadDict(dictPath)
        initialized = detPredictor != null && recPredictor != null && clsPredictor != null && dict.isNotEmpty()
        Log.i(TAG, "PaddleLite OCR 初始化完成: dict=${dict.size}")
        return initialized
    }

    private fun ensureOpencvLoaded() {
        if (!opencvLoaded) {
            System.loadLibrary("opencv_java4")
            opencvLoaded = true
        }
    }

    private fun loadPredictor(modelPath: String, threads: Int): PaddlePredictor? {
        val config = MobileConfig()
        config.setModelFromFile(modelPath)
        config.setThreads(threads)
        config.setPowerMode(PowerMode.LITE_POWER_HIGH)
        return PaddlePredictor.createPaddlePredictor(config)
    }

    private fun loadDict(path: String): List<String> {
        if (!File(path).exists()) return emptyList()
        return try {
            FileInputStream(path).bufferedReader().readLines()
        } catch (e: Exception) {
            Log.e(TAG, "词典加载失败: ${e.message}")
            emptyList()
        }
    }

    /**
     * 识别整图所有文本块。
     * 返回 List<Map<String, Any>>：text / left / top / width / height / confidence
     */
    fun recognizeAll(imagePath: String): List<Map<String, Any>> {
        if (!initialized) throw IllegalStateException("请先调用 init 加载模型")
        val bitmap = BitmapFactory.decodeFile(imagePath)
            ?: throw IllegalArgumentException("图片解码失败: $imagePath")
        val src = Mat()
        Utils.bitmapToMat(bitmap, src)
        if (src.channels() == 4) Imgproc.cvtColor(src, src, Imgproc.COLOR_RGBA2RGB)

        val scale = minOf(1f, DET_MAX_SIDE_LEN.toFloat() / maxOf(src.cols(), src.rows()))
        val detMat = Mat()
        Imgproc.resize(src, detMat, Size(src.cols() * scale.toDouble(), src.rows() * scale.toDouble()))
        val boxes = detTextLines(detMat)

        val blocks = mutableListOf<Map<String, Any>>()
        for (box in boxes) {
            try {
                val crop = perspectiveCrop(src, box, scale)
                if (crop.cols() < 2 || crop.rows() < 2) continue
                if (clsPredictor != null && predictCls(crop) == 1) {
                    Core.rotate(crop, crop, Core.ROTATE_180)
                }
                val (text, confidence) = recognizeText(crop)
                if (text.isEmpty()) continue
                val xs = box.map { it.x / scale }
                val ys = box.map { it.y / scale }
                val minX = xs.min(); val minY = ys.min()
                val maxX = xs.max(); val maxY = ys.max()
                blocks.add(mapOf(
                    "text" to text,
                    "left" to minX,
                    "top" to minY,
                    "width" to (maxX - minX),
                    "height" to (maxY - minY),
                    "confidence" to confidence,
                ))
            } catch (e: Exception) {
                Log.w(TAG, "单行文本识别失败（跳过）: ${e.message}")
            }
        }
        src.release(); detMat.release()
        return blocks
    }

    /** 释放 predictor。 */
    fun dispose() {
        detPredictor = null
        recPredictor = null
        clsPredictor = null
        initialized = false
    }

    // ── det：文本检测 ──

    private fun detTextLines(detMat: Mat): List<List<Point>> {
        val input = detPreprocess(detMat)
        val predictor = detPredictor!!
        val inTensor = predictor.getInput(0)!!
        inTensor.resize(longArrayOf(1L, 3L, input.h.toLong(), input.w.toLong()))
        inTensor.setData(input.data)
        predictor.run()

        val outTensor = predictor.getOutput(0)!!
        val shape = outTensor.shape()
        val h = shape[2].toInt()
        val w = shape[3].toInt()
        val prob = outTensor.getFloatData()

        val probMat = Mat(h, w, CvType.CV_32F)
        for (i in 0 until h) {
            for (j in 0 until w) {
                val v = prob[i * w + j]
                probMat.put(i, j, 1.0 / (1.0 + Math.exp(-v.toDouble())))
            }
        }

        val bin = Mat()
        Imgproc.threshold(probMat, bin, DET_THRESH.toDouble(), 255.0, Imgproc.THRESH_BINARY)
        bin.convertTo(bin, CvType.CV_8UC1)

        val contours = mutableListOf<MatOfPoint>()
        Imgproc.findContours(bin, contours, Mat(), Imgproc.RETR_LIST, Imgproc.CHAIN_APPROX_SIMPLE)

        val boxes = mutableListOf<List<Point>>()
        for (contour in contours) {
            val rect = Imgproc.minAreaRect(MatOfPoint2f(*contour.toArray()))
            val area = rect.size.width * rect.size.height
            if (area < 3.0 * 3.0) continue

            val box = rect.toVertices()
            var scoreSum = 0.0
            for (p in box) {
                val px = p.x.toInt().coerceIn(0, w - 1)
                val py = p.y.toInt().coerceIn(0, h - 1)
                var s = 0.0
                probMat.get(py, px).also { s = it[0] }
                scoreSum += s
            }
            if (scoreSum / box.size < DET_BOX_THRESH) continue
            boxes.add(box)
        }
        probMat.release(); bin.release()
        boxes.sortBy { it.minOf { p -> p.y } * 10000 + it.minOf { p -> p.x } }
        return boxes
    }

    private fun detPreprocess(mat: Mat): PreprocessedTensor {
        val maxSide = maxOf(mat.cols(), mat.rows())
        val ratio = if (maxSide > DET_MAX_SIDE_LEN) DET_MAX_SIDE_LEN.toFloat() / maxSide else 1f
        val dst = Mat()
        Imgproc.resize(mat, dst, Size(mat.cols() * ratio.toDouble(), mat.rows() * ratio.toDouble()))
        val w = dst.cols(); val h = dst.rows()
        val data = FloatArray(3 * h * w)
        for (c in 0 until 3) {
            for (y in 0 until h) {
                for (x in 0 until w) {
                    val v = dst.get(y, x)[c].toFloat()
                    data[c * h * w + y * w + x] = (v / 255f - NORMALIZE_MEAN) / NORMALIZE_STD
                }
            }
        }
        dst.release()
        return PreprocessedTensor(data, h, w)
    }

    // ── cls：方向分类 ──

    private fun predictCls(crop: Mat): Int {
        val input = clsPreprocess(crop)
        val predictor = clsPredictor!!
        val inTensor = predictor.getInput(0)!!
        inTensor.resize(longArrayOf(1L, 3L, input.h.toLong(), input.w.toLong()))
        inTensor.setData(input.data)
        predictor.run()
        val out = predictor.getOutput(0)!!.getFloatData()
        return if (out[1] > CLS_THRESH) 1 else 0
    }

    private fun clsPreprocess(mat: Mat): PreprocessedTensor {
        val dst = Mat()
        Imgproc.resize(mat, dst, Size(192.0, 48.0))
        val w = dst.cols(); val h = dst.rows()
        val data = FloatArray(3 * h * w)
        for (c in 0 until 3) {
            for (y in 0 until h) {
                for (x in 0 until w) {
                    val v = dst.get(y, x)[c].toFloat()
                    data[c * h * w + y * w + x] = (v / 255f - NORMALIZE_MEAN) / NORMALIZE_STD
                }
            }
        }
        dst.release()
        return PreprocessedTensor(data, h, w)
    }

    // ── rec：文本识别 ──

    private fun recognizeText(line: Mat): Pair<String, Double> {
        val input = recPreprocess(line)
        val predictor = recPredictor!!
        val inTensor = predictor.getInput(0)!!
        inTensor.resize(longArrayOf(1L, 3L, input.h.toLong(), input.w.toLong()))
        inTensor.setData(input.data)
        predictor.run()
        val outTensor = predictor.getOutput(0)!!
        val shape = outTensor.shape()
        val seqLen = shape[1].toInt()
        val dictSize = shape[2].toInt()
        val out = outTensor.getFloatData()

        val sb = StringBuilder()
        var prevIdx = -1
        var confSum = 0.0
        var n = 0
        for (t in 0 until seqLen) {
            var bestIdx = 0
            var bestV = -1e9f
            var maxV = -1e9f
            var softmaxSum = 0f
            for (c in 0 until dictSize) {
                val v = out[t * dictSize + c]
                if (v > bestV) { bestV = v; bestIdx = c }
                if (v > maxV) maxV = v
                softmaxSum += Math.exp(v.toDouble()).toFloat()
            }
            val score = Math.exp(bestV.toDouble()) / softmaxSum.toDouble()
            if (bestIdx != prevIdx && bestIdx != 0) {
                if (bestIdx - 1 < dict.size) {
                    sb.append(dict[bestIdx - 1])
                    confSum += score
                    n++
                }
            }
            prevIdx = bestIdx
        }
        val text = sb.toString()
        val confidence = if (n > 0 && text.isNotEmpty()) confSum / n else 0.0
        return text to confidence
    }

    private fun recPreprocess(mat: Mat): PreprocessedTensor {
        val h = REC_IMAGE_HEIGHT
        val ratio = mat.cols().toFloat() / mat.rows()
        var w = (REC_IMAGE_HEIGHT * ratio).toInt()
        w = ((w + 31) / 32) * 32
        w = w.coerceAtLeast(32)
        val dst = Mat()
        Imgproc.resize(mat, dst, Size(w.toDouble(), h.toDouble()))
        val data = FloatArray(3 * h * w)
        for (c in 0 until 3) {
            for (y in 0 until h) {
                for (x in 0 until w) {
                    val v = dst.get(y, x)[c].toFloat()
                    data[c * h * w + y * w + x] = (v / 255f - NORMALIZE_MEAN) / NORMALIZE_STD
                }
            }
        }
        dst.release()
        return PreprocessedTensor(data, h, w)
    }

    // ── 工具 ──

    private fun perspectiveCrop(src: Mat, box: List<Point>, scale: Float): Mat {
        val sorted = sortBoxPoints(box)
        val dstW = Math.hypot(sorted[1].x - sorted[0].x, sorted[1].y - sorted[0].y).toInt() + 1
        val dstH = Math.hypot(sorted[3].x - sorted[0].x, sorted[3].y - sorted[0].y).toInt() + 1
        if (dstW < 2 || dstH < 2) return Mat()

        val srcPts = MatOfPoint2f(*sorted.toTypedArray())
        val dstPts = MatOfPoint2f(
            Point(0.0, 0.0),
            Point((dstW - 1).toDouble(), 0.0),
            Point((dstW - 1).toDouble(), (dstH - 1).toDouble()),
            Point(0.0, (dstH - 1).toDouble()),
        )
        val m = Imgproc.getPerspectiveTransform(srcPts, dstPts)
        val out = Mat()
        Imgproc.warpPerspective(src, out, m, Size(dstW.toDouble(), dstH.toDouble()))
        m.release(); srcPts.release(); dstPts.release()
        return out
    }

    private fun sortBoxPoints(pts: List<Point>): List<Point> {
        val sortedByY = pts.sortedBy { it.y }
        val top = sortedByY.take(2).sortedBy { it.x }
        val bottom = sortedByY.takeLast(2).sortedBy { it.x }
        return listOf(top[0], top[1], bottom[1], bottom[0])
    }
}

/** det/cls/rec 预处理产物：CHW 归一化 float 数组 + 高宽。 */
private class PreprocessedTensor(val data: FloatArray, val h: Int, val w: Int)

/** RotatedRect → 四顶点（按角度参数化，替代内部 API 差异）。 */
private fun RotatedRect.toVertices(): List<Point> {
    val angle = this.angle
    val w = this.size.width
    val h = this.size.height
    val rad = Math.toRadians(angle.toDouble())
    val cos = Math.cos(rad)
    val sin = Math.sin(rad)
    val dx = w / 2
    val dy = h / 2
    fun rot(px: Double, py: Double): Point {
        val x = px * cos - py * sin
        val y = px * sin + py * cos
        return Point(this.center.x + x, this.center.y + y)
    }
    return listOf(rot(-dx, -dy), rot(dx, -dy), rot(dx, dy), rot(-dx, dy))
}