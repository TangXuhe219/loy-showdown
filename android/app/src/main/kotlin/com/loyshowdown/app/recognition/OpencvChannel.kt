package com.loyshowdown.app.recognition

import android.graphics.Bitmap
import android.graphics.BitmapFactory
import android.util.Log
import org.opencv.android.Utils
import org.opencv.core.Core
import org.opencv.core.CvType
import org.opencv.core.DMatch
import org.opencv.core.Mat
import org.opencv.core.MatOfDMatch
import org.opencv.core.MatOfKeyPoint
import org.opencv.core.MatOfPoint
import org.opencv.core.MatOfPoint2f
import org.opencv.core.Point
import org.opencv.core.Size
import org.opencv.features2d.BFMatcher
import org.opencv.features2d.ORB
import org.opencv.imgcodecs.Imgcodecs
import org.opencv.imgproc.Imgproc
import java.io.File
import java.io.FileOutputStream
import java.util.Base64

/**
 * OpenCV 拍摄预处理 + 特征匹配工具（原 MethodChannel 处理器，已重构为直接调用）。
 *
 * 实际实现效果：
 * - 自适应二值化（滤反光）/ 透视矫正（拉平）/ ORB 特征提取与匹配
 * - ORB 参数严格遵循 `OrbParams` 契约（Dart 侧 `visual_entity_matcher.dart`），
 *   与 Python 导出器一致，保证在线描述子与离线库可比对（ADR-10）
 *
 * 方法：
 * - adaptiveThreshold(imagePath, outputPath, blockSize, cValue) → 二值图输出路径
 * - perspectiveCorrect(imagePath, outputPath, points[4]) → 拉平输出路径
 * - orbExtract(imagePath) → {keypoints:[{x,y,size,angle,response}], descriptorsBase64}
 * - orbMatch(queryBase64, referenceBase64) → 匹配对数（Hamming + Lowe 比例检验）
 */
class OpencvChannel {
    companion object {
        const val CHANNEL = "loy_showdown/opencv"
        private const val TAG = "LoyOpencv"

        // ORB 参数契约（与 Dart OrbParams / Python export_resource_vectors.py 一致，ADR-10）
        private const val ORB_N_FEATURES = 500
        private const val ORB_SCALE_FACTOR = 1.2f
        private const val ORB_N_LEVELS = 8
        private const val ORB_EDGE_THRESHOLD = 31
        private const val ORB_WTA_K = 2
        private const val ORB_PATCH_SIZE = 31
        private const val ORB_FAST_THRESHOLD = 20

        /** Lowe 比例检验阈值：最近/次近距离比（0.75 标准值）。 */
        private const val LOWE_RATIO = 0.75f
    }

    private var loaded = false

    private fun ensureLoaded() {
        if (!loaded) {
            System.loadLibrary("opencv_java4")
            loaded = true
        }
    }

    /** 返回 OpenCV 版本号。 */
    fun version(): String {
        ensureLoaded()
        return org.opencv.core.Core.VERSION
    }

    /** 自适应二值化（滤屏幕反光白斑）。返回输出路径。 */
    fun adaptiveThreshold(srcPath: String, outPath: String, blockSize: Int = 41, cValue: Double = 15.0): String {
        ensureLoaded()
        val src = readMat(srcPath)
        val gray = Mat()
        Imgproc.cvtColor(src, gray, Imgproc.COLOR_RGB2GRAY)
        val out = Mat()
        Imgproc.adaptiveThreshold(gray, out, 255.0,
            Imgproc.ADAPTIVE_THRESH_GAUSSIAN_C, Imgproc.THRESH_BINARY,
            if (blockSize % 2 == 0) blockSize + 1 else blockSize,
            cValue
        )
        writeMat(out, outPath)
        src.release(); gray.release(); out.release()
        return outPath
    }

    /** 透视矫正：四个角点拉平为矩形。points = [[x,y]×4]（左上/右上/右下/左下）。 */
    fun perspectiveCorrect(srcPath: String, outPath: String, points: List<List<Double>>): String {
        ensureLoaded()
        if (points.size != 4) throw IllegalArgumentException("points 必须为 4 个 [x,y]")
        val src = readMat(srcPath)
        val srcPts = MatOfPoint2f()
        val list = ArrayList<Point>(4)
        for (p in points) list.add(Point(p[0], p[1]))
        srcPts.fromList(list)

        val w1 = dist(list[0], list[1]); val w2 = dist(list[3], list[2])
        val h1 = dist(list[0], list[3]); val h2 = dist(list[1], list[2])
        val dstW = maxOf(w1, w2).toInt()
        val dstH = maxOf(h1, h2).toInt()
        val dstPts = MatOfPoint2f(
            Point(0.0, 0.0),
            Point((dstW - 1).toDouble(), 0.0),
            Point((dstW - 1).toDouble(), (dstH - 1).toDouble()),
            Point(0.0, (dstH - 1).toDouble()),
        )
        val m = Imgproc.getPerspectiveTransform(srcPts, dstPts)
        val out = Mat()
        Imgproc.warpPerspective(src, out, m, Size(dstW.toDouble(), dstH.toDouble()))
        writeMat(out, outPath)
        src.release(); srcPts.release(); dstPts.release(); m.release(); out.release()
        return outPath
    }

    /**
     * 提取 ORB 特征。
     * 返回 { keypoints: [{x,y,size,angle,response}], descriptorsBase64 }。
     */
    fun orbExtract(srcPath: String): Map<String, Any> {
        ensureLoaded()
        val src = readMat(srcPath)
        val orb = ORB.create(
            ORB_N_FEATURES, ORB_SCALE_FACTOR, ORB_N_LEVELS, ORB_EDGE_THRESHOLD,
            0, ORB_WTA_K, ORB.HARRIS_SCORE, ORB_PATCH_SIZE, ORB_FAST_THRESHOLD
        )
        val kps = MatOfKeyPoint()
        val desc = Mat()
        orb.detectAndCompute(src, Mat(), kps, desc)

        val kpList = kps.toList()
        val kpJson = kpList.map { kp ->
            mapOf(
                "x" to kp.pt.x,
                "y" to kp.pt.y,
                "size" to kp.size.toDouble(),
                "angle" to kp.angle.toDouble(),
                "response" to kp.response.toDouble(),
            )
        }
        val descBytes = ByteArray(desc.rows() * desc.cols())
        desc.get(0, 0, descBytes)
        val b64 = Base64.getEncoder().encodeToString(descBytes)

        src.release(); kps.release(); desc.release()
        return mapOf("keypoints" to kpJson, "descriptorsBase64" to b64)
    }

    /** BFMatcher Hamming + Lowe 比例检验，返回有效匹配对数（0 = 无匹配）。 */
    fun orbMatchCount(queryBase64: String, referenceBase64: String): Int {
        ensureLoaded()
        val q = MatOfByteDesc(queryBase64)
        val r = MatOfByteDesc(referenceBase64)
        if (q.desc.rows() == 0 || r.desc.rows() == 0) return 0

        val matcher = BFMatcher(org.opencv.features2d.DescriptorMatcher.BRUTEFORCE_HAMMING, false)
        val knn = ArrayList<MatOfDMatch>()
        matcher.knnMatch(q.desc, r.desc, knn, 2)

        var good = 0
        for (pair in knn) {
            val arr = pair.toArray()
            if (arr.size >= 2 && arr[0].distance < LOWE_RATIO * arr[1].distance) good++
        }
        return good
    }

    // ── 工具 ──

    private fun readMat(path: String): Mat {
        val bitmap = BitmapFactory.decodeFile(path)
            ?: throw IllegalArgumentException("图片解码失败: $path")
        val mat = Mat()
        Utils.bitmapToMat(bitmap, mat)
        if (mat.channels() == 4) Imgproc.cvtColor(mat, mat, Imgproc.COLOR_RGBA2RGB)
        return mat
    }

    private fun writeMat(mat: Mat, outPath: String) {
        val bmp = Bitmap.createBitmap(mat.cols(), mat.rows(), Bitmap.Config.ARGB_8888)
        Utils.matToBitmap(mat, bmp)
        File(parentFile(outPath)).mkdirs()
        FileOutputStream(outPath).use { bmp.compress(Bitmap.CompressFormat.PNG, 100, it) }
    }

    private fun parentFile(path: String): String = File(path).parent ?: "."

    private fun dist(a: Point, b: Point): Double {
        val dx = a.x - b.x
        val dy = a.y - b.y
        return Math.sqrt(dx * dx + dy * dy)
    }
}

/** Base64 描述子 → ORB Mat（CV_8UC1，32 字节/行）。 */
private class MatOfByteDesc(base64: String) {
    val desc: Mat = run {
        val bytes = Base64.getDecoder().decode(base64)
        if (bytes.isEmpty()) return@run Mat()
        val rows = bytes.size / 32
        val m = Mat(rows, 32, CvType.CV_8UC1)
        m.put(0, 0, bytes)
        m
    }
}