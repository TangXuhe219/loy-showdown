package com.loyshowdown.app.overlay.hud

import android.content.Context
import android.graphics.BitmapFactory
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.drawBehind
import androidx.compose.ui.graphics.FilterQuality
import androidx.compose.ui.graphics.ImageBitmap
import androidx.compose.ui.graphics.asImageBitmap
import androidx.compose.ui.graphics.drawscope.DrawScope
import androidx.compose.ui.unit.IntOffset
import androidx.compose.ui.unit.IntSize
import org.json.JSONObject
import kotlin.math.min
import kotlin.math.roundToInt

/**
 * HUD 贴图（**游戏自带**图集 `Atlas/Combat` 的切图，产物见 `assets/hud/`）。
 *
 * 为什么用游戏贴图而不是自绘圆角块：HUD 是贴在游戏画面上的浮层，自绘的深灰圆角块与
 * 游戏 UI 语言不一致（用户 2026-11-10 判据：「Compose nine-patch 替换深灰圆角块」）。
 * 贴图 + 9-slice 拉伸可以既保持游戏原始圆角/描边，又适配任意块尺寸。
 *
 * 产物来源与可重跑命令见 `tools/hud/export_atlas_sprites.py`（切片参数写死在那边的
 * `manifest`：`slice_uniform` = 对称角半径，源图像素）。
 *
 * 加载失败 = 返回空 map，调用方退回纯色圆角块（**不允许因此不出内容**，L1-019 只约束数值口径，
 * 不约束装饰层；这里退的是装饰不是数据）。
 *
 * ✅ L1-003（纯装饰，不含业务）、L1-007（颜色仍取 tokens，贴图只是形状）、L2-018（产物入 assets 复用）
 */
data class HudSprite(
    val image: ImageBitmap,
    /** 9-slice 角内缩（源图像素，对称）。0 = 整图缩放（球/徽记这类不可拉伸的贴图）。 */
    val inset: Int = 0,
) {

    /**
     * 按当前 DrawScope 尺寸绘制。
     *
     * 9-slice 内缩**跟随目标高度缩放**（`inset × 目标高/源高`），并压到 `min(w,h)/2`：
     * 纯 1:1 像素内缩在 3x 屏上角会小到看不见，纯比例拉伸又会让长条两端的圆角变成椭圆。
     */
    fun draw(scope: DrawScope, alpha: Float = 1f) {
        val w = scope.size.width.roundToInt().coerceAtLeast(1)
        val h = scope.size.height.roundToInt().coerceAtLeast(1)
        val srcW = image.width
        val srcH = image.height
        val sInset = min(inset, min(srcW, srcH) / 3)
        // 退化尺寸守卫（实机 2026-11-10 崩溃根因）：块的某一边被量到 1px 时
        // `min(w,h)/2 == 0`，`coerceIn(1, 0)` 会抛 IllegalArgumentException
        // （"Cannot coerce value to an empty range"）并**打死整个 overlay 服务**
        // ——屏上表现为球/面板/HUD 一起消失，日志只剩崩溃栈。
        // 这么小的尺寸没有 9-slice 可言，直接按整图绘制（也顺带避免除零）。
        val maxInset = min(w, h) / 2
        if (sInset < 2 || maxInset < 1) {
            scope.drawImage(
                image = image,
                dstOffset = IntOffset.Zero,
                dstSize = IntSize(w, h),
                alpha = alpha,
                filterQuality = FilterQuality.High,
            )
            return
        }
        val dInset = (sInset * (h.toFloat() / srcH)).roundToInt().coerceIn(1, maxInset)
        val sx = intArrayOf(0, sInset, srcW - sInset, srcW)
        val sy = intArrayOf(0, sInset, srcH - sInset, srcH)
        val dx = intArrayOf(0, dInset, w - dInset, w)
        val dy = intArrayOf(0, dInset, h - dInset, h)
        for (j in 0..2) {
            for (i in 0..2) {
                val sw = sx[i + 1] - sx[i]
                val sh = sy[j + 1] - sy[j]
                val dw = dx[i + 1] - dx[i]
                val dh = dy[j + 1] - dy[j]
                if (sw <= 0 || sh <= 0 || dw <= 0 || dh <= 0) continue
                scope.drawImage(
                    image = image,
                    srcOffset = IntOffset(sx[i], sy[j]),
                    srcSize = IntSize(sw, sh),
                    dstOffset = IntOffset(dx[i], dy[j]),
                    dstSize = IntSize(dw, dh),
                    alpha = alpha,
                    filterQuality = FilterQuality.High,
                )
            }
        }
    }
}

/** 贴图绘制修饰符（`null` = 什么都不画，调用方自己兜底）。 */
fun Modifier.hudSprite(sprite: HudSprite?, alpha: Float = 1f): Modifier {
    if (sprite == null) return this
    return this.drawBehind { sprite.draw(this, alpha) }
}

/** HUD 贴图登记表（key = sprite 名，与 `hud_sprites.json` 同名）。 */
object HudTextures {

    private const val MANIFEST = "hud/hud_sprites.json"

    /** 用到的 5 张（顺序 = 优先顺序；`img_hpbaise` 行底 / `jineng_di` 气泡 / `Select_jineng` 选中徽记）。 */
    val NAMES = listOf("img_qiu", "img_tiao", "img_hpbaise", "jineng_di", "Select_jineng")

    /**
     * 加载全部贴图（一次，进程内复用）。
     *
     * 缺图/坏图**逐张跳过**（不整体失败）：HUD 依然可用，只是该块退回纯色圆角块。
     */
    fun load(context: Context): Map<String, HudSprite> {
        val insets = runCatching { readInsets(context) }.getOrDefault(emptyMap())
        val out = LinkedHashMap<String, HudSprite>(NAMES.size)
        for (name in NAMES) {
            val bmp = runCatching {
                context.assets.open("hud/$name.png").use { BitmapFactory.decodeStream(it) }
            }.getOrNull() ?: continue
            out[name] = HudSprite(bmp.asImageBitmap(), insets[name] ?: 0)
        }
        return out
    }

    /** `hud_sprites.json` → name → `slice_uniform`（缺 manifest 时全部按整图缩放）。 */
    private fun readInsets(context: Context): Map<String, Int> {
        val text = context.assets.open(MANIFEST).bufferedReader().use { it.readText() }
        val root = JSONObject(text)
        val out = HashMap<String, Int>(root.length())
        for (name in root.keys()) {
            val o = root.optJSONObject(name) ?: continue
            if (!o.optBoolean("nine_slice", false)) continue
            out[name] = o.optInt("slice_uniform", 0)
        }
        return out
    }
}
