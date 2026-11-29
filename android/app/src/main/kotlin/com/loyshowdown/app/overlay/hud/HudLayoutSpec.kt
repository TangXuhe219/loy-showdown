package com.loyshowdown.app.overlay.hud

import org.json.JSONObject

/**
 * HUD 布局规格（`assets/config/hud_layout_android.json` 的 Kotlin 侧解析）。
 *
 * 设计口径：**位置与视觉量全是数据**（契约 §4）。本类只把数据翻成 [HudGeometry.Block]
 * 与展示元信息（字号表 / 行高表 / 配色表），不做任何坐标计算（计算在 [HudGeometry]），
 * 不读业务状态（在 `HudController`）。
 *
 * v2（2026-11-10，用户严令逐一对齐同行）：新增
 * - [fonts] 字号表（键→设计px）：**固定值**，取代旧 `font_size` 单值与一切行高比例推算；
 * - [rowHeights] 行高表（键→设计px）；
 * - [paletteRef]/[Palette] 配色表（同行军绿主题，ARGB 直读自其 DEX）；
 * - `side:"right_edge"`（池右缘贴敌方血条右缘）。
 *
 * ✅ L1-007/008（零硬编码几何/字号/配色）、L2-004（纯解析，可单测）
 */
data class HudBlockSpec(
    /** 几何（锚 + 位移 + 尺寸 + 是否可点）。 */
    val block: HudGeometry.Block,
    /** 生效场景（`battle` / `battle_7skills`）；null = 全部场景。 */
    val scene: String?,
    /** 行语义（与渲染器约定，如 `hp_pct` / `speed_range`）。 */
    val rows: List<String>,
    /** 可折叠块（印记/技能池）：头行可点。 */
    val collapsible: Boolean,
    /** 是否启用（`false` = 未纳入验收）。 */
    val enabled: Boolean,
    /** 展开态几何（可折叠块用）。null = 不折叠。 */
    val expandedBlock: HudGeometry.Block? = null,
    /** 折叠态几何（默认 = [block]；技能池这类"默认展开"的块用它表达收起高度）。 */
    val collapsedBlock: HudGeometry.Block? = null,
    /** 字号表（键→设计px，如 `name`/`damage`/`value`）。 */
    val fonts: Map<String, Float> = emptyMap(),
    /** 行高表（键→设计px，如 `row`=64 / `header`=52）。 */
    val rowHeights: Map<String, Float> = emptyMap(),
    /** 配色表（ARGB Long）。 */
    val palette: Palette = Palette(),
    /** 旧版单字号（v2 起仅兜底；新代码一律走 [fonts]）。 */
    @Deprecated("v2：用 fonts 表") val fontSize: Float? = null,
)

/** 一套配色（ARGB 0xAARRGGBB；缺键 = 调用方退回 Tokens）。 */
data class Palette(val colors: Map<String, Long> = emptyMap()) {
    fun argb(key: String): Long? = colors[key]
}

data class HudLayoutSpec(
    val blocks: List<HudBlockSpec>,
    /** 命名配色表（`palettes.pool` / `palettes.marks`）。 */
    val palettes: Map<String, Palette> = emptyMap(),
) {

    /** 当前场景应渲染的块（保持文件顺序 = 层序）。 */
    fun forScene(scene: String): List<HudBlockSpec> =
        blocks.filter { it.enabled && (it.scene == null || it.scene == scene) }

    companion object {
        /** 解析整份布局；结构非法返回 null（调用方据此不渲染，不猜）。 */
        fun parse(json: String): HudLayoutSpec? = runCatching {
            val root = JSONObject(json)
            val arr = root.optJSONArray("blocks") ?: return null
            val palettes = HashMap<String, Palette>()
            root.optJSONObject("palettes")?.let { p ->
                val keys = p.keys()
                while (keys.hasNext()) {
                    val name = keys.next()
                    p.optJSONObject(name)?.let { obj ->
                        val colors = HashMap<String, Long>()
                        val ck = obj.keys()
                        while (ck.hasNext()) {
                            val k = ck.next()
                            parseArgb(obj.optString(k))?.let { colors[k] = it }
                        }
                        palettes[name] = Palette(colors)
                    }
                }
            }
            val out = ArrayList<HudBlockSpec>(arr.length())
            for (i in 0 until arr.length()) {
                val o = arr.optJSONObject(i) ?: continue
                parseBlock(o, palettes)?.let(out::add)
            }
            HudLayoutSpec(out, palettes)
        }.getOrNull()

        /** `#AARRGGBB` → Long；非法返回 null（配色缺键退 Tokens，不猜）。 */
        private fun parseArgb(s: String): Long? = runCatching {
            require(s.startsWith("#") && (s.length == 7 || s.length == 9)) { "argb" }
            if (s.length == 9) s.substring(1).toLong(16)
            else 0xFF000000L or s.substring(1).toLong(16)
        }.getOrNull()

        private fun parseFloatMap(o: JSONObject?, key: String): Map<String, Float> {
            val obj = o?.optJSONObject(key) ?: return emptyMap()
            val out = HashMap<String, Float>()
            val keys = obj.keys()
            while (keys.hasNext()) {
                val k = keys.next()
                obj.optDouble(k, Double.NaN).takeIf { !it.isNaN() }?.let { out[k] = it.toFloat() }
            }
            return out
        }

        private fun parseBlock(o: JSONObject, palettes: Map<String, Palette>): HudBlockSpec? {
            val id = o.optString("id", "").ifBlank { return null }
            val anchor = o.optJSONObject("anchor")
            val size = o.optJSONObject("size")
            val mode = anchor?.optString("mode", "")?.takeIf { it != "null" } ?: ""
            // 注意：`"region": null` 时 org.json 的 optString 可能返回字面量 "null"，必须过滤
            val region = anchor?.optString("region", "")?.takeIf { it.isNotBlank() && it != "null" }
            val abs = anchor?.optJSONObject("abs")

            val eachTemplate = if (mode == "each") region else null
            val absCx = abs?.optDouble("cx", Double.NaN)?.takeIf { !it.isNaN() }?.toFloat()
            val absCy = abs?.optDouble("cy", Double.NaN)?.takeIf { !it.isNaN() }?.toFloat()
            val side = when (anchor?.optString("side", "left")) {
                "right" -> HudGeometry.Side.RIGHT
                "right_edge" -> HudGeometry.Side.RIGHT_EDGE
                else -> HudGeometry.Side.LEFT
            }
            val block = HudGeometry.Block(
                id = id,
                anchorRegion = if (eachTemplate == null && absCx == null) region else null,
                side = side,
                dx = anchor?.optDouble("dx", 0.0)?.toFloat() ?: 0f,
                dy = anchor?.optDouble("dy", 0.0)?.toFloat() ?: 0f,
                absCx = absCx,
                absCy = absCy,
                eachTemplate = eachTemplate,
                width = size?.optInt("w", 0) ?: 0,
                height = size?.optInt("h", 0) ?: 0,
                inset = o.optDouble("inset", 0.0).toFloat(),
                touch = o.optBoolean("touch", false),
            )
            // 尺寸 0 = **窗口自适应内容**（R6c：WRAP_CONTENT，OverlayWindowManager 承担）；
            // 非 each 模式必须**显式给了尺寸键**（w/h 至少出现一个）或为 0——防止旧版 typo 静默丢块
            if (!o.has("size") && eachTemplate == null) return null
            val rows = ArrayList<String>()
            o.optJSONArray("rows")?.let { ra ->
                for (i in 0 until ra.length()) ra.optString(i).takeIf { it.isNotBlank() }?.let(rows::add)
            }
            val collapsedSize = o.optJSONObject("collapsed_size")
            val collapsedBlock = collapsedSize?.let {
                block.copy(width = it.optInt("w", block.width), height = it.optInt("h", block.height))
            }
            val expandedSize = o.optJSONObject("expanded_size")
            val expandedBlock = expandedSize?.let {
                block.copy(width = it.optInt("w", block.width), height = it.optInt("h", block.height))
            }
            return HudBlockSpec(
                block = block,
                scene = o.optString("scene", "")?.ifBlank { null },
                rows = rows,
                collapsible = o.optBoolean("collapsible", false),
                enabled = o.optBoolean("enabled", true),
                expandedBlock = expandedBlock,
                collapsedBlock = collapsedBlock,
                fonts = parseFloatMap(o, "fonts"),
                rowHeights = parseFloatMap(o, "row_h"),
                palette = palettes[o.optString("palette_ref", "")] ?: Palette(),
                fontSize = o.optDouble("font_size", Double.NaN).takeIf { !it.isNaN() }?.toFloat(),
            )
        }
    }
}
