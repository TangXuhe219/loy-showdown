package com.loyshowdown.app.theme

import android.content.Context
import android.graphics.Color as AndroidColor
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.toArgb
import com.loyshowdown.core.ui.theme.BuiltinThemes
import com.loyshowdown.core.ui.theme.ThemePackData
import com.loyshowdown.core.ui.theme.ThemeRegistry
import java.io.File
import kotlin.math.max
import kotlin.math.min
import kotlin.math.pow
import kotlin.math.roundToInt
import org.json.JSONObject

/**
 * 用户主题包存储 + 导入校验（ADR-274 P3-Android）。
 *
 * 位置：`filesDir/themes/<id>.json`（目录即边界；不进库、不进缓存）。
 *
 * 校验口径与 Web `validateTheme` **同一规则集**（§6.2 / §6.3）：
 * 结构 → 键白名单 → 颜色值 → **WCAG 对比度**（正文 4.5 / UI 3.0 阻断、3.0–4.5 告警、
 * 辅助信息与非文本降为告警）。同一份文件在 Web 与 Android 的接受/拒绝结果一致（A15 收敛）。
 *
 * 注册：载入后经 `ThemeRegistry.registerUserPacks` 注入，core/ui 不碰文件 IO（L1-013）。
 *
 * ✅ 符合 L1-013（IO 收敛壳层）、L1-015（读取有上限）、L2-004（校验纯逻辑可单测）
 */
object ThemePackStore {

    /** 单包上限（与 Web MAX_PACK_BYTES 一致） */
    const val MAX_PACK_BYTES = 64 * 1024
    /** 数量上限（与 Web MAX_USER_PACKS 一致） */
    const val MAX_USER_PACKS = 20

    // 对比度阈值（与 shared-ui validateTheme.ts 的三个常量逐值一致）
    const val CONTRAST_TEXT_MIN = 4.5
    const val CONTRAST_UI_MIN = 3.0
    const val CONTRAST_UI_WARN = 4.5
    const val CONTRAST_BORDER_MIN = 1.5

    private val ID_RE = Regex("^user\\.[a-z0-9][a-z0-9-]{1,40}$")
    private val SEMVER_RE = Regex("^\\d+\\.\\d+\\.\\d+$")
    private val HEX_RE = Regex("^#[0-9a-fA-F]{6}$")
    private val RGBA_RE = Regex(
        "^rgba?\\(\\s*(\\d{1,3})\\s*,\\s*(\\d{1,3})\\s*,\\s*(\\d{1,3})\\s*(?:,\\s*(0|1|0?\\.\\d+)\\s*)?\\)$"
    )
    private val FORBIDDEN =
        Regex("(url\\s*\\(|expression\\s*\\(|var\\s*\\(|javascript:|[;{}<>\\\\])", RegexOption.IGNORE_CASE)

    data class ImportResult(
        val pack: ThemePackData?,
        val errors: List<String> = emptyList(),
        val warnings: List<String> = emptyList(),
    )

    // ── 文件 ──────────────────────────────────────────────────────────

    private fun dir(context: Context): File =
        File(context.filesDir, "themes").apply { if (!exists()) mkdirs() }

    private fun fileOf(context: Context, id: String): File = File(dir(context), "$id.json")

    fun installedIds(context: Context): List<String> =
        dir(context).listFiles { f -> f.isFile && f.name.endsWith(".json") }
            ?.map { it.name.removeSuffix(".json") }
            ?.filter { ID_RE.matches(it) }
            ?.sorted()
            ?: emptyList()

    /** 载入并校验全部用户包（坏文件跳过，不抛错——启动路径不允许被单个坏包拖死） */
    fun loadAll(context: Context): List<ThemePackData> =
        installedIds(context).mapNotNull { id -> readText(context, id)?.let { parse(it).pack } }

    /** 读原始文本（导出用） */
    fun readText(context: Context, id: String): String? = runCatching {
        val file = fileOf(context, id)
        if (!file.exists() || file.length() > MAX_PACK_BYTES) null else file.readText()
    }.getOrNull()

    /** 导入：校验通过才落盘；同名 id 直接覆盖（UI 已确认） */
    fun importPack(context: Context, text: String): ImportResult {
        val parsed = parse(text)
        val pack = parsed.pack ?: return parsed
        val existing = installedIds(context)
        if (pack.id !in existing && existing.size >= MAX_USER_PACKS) {
            return ImportResult(null, listOf("用户主题最多 $MAX_USER_PACKS 个，请先删除不用的"))
        }
        return runCatching {
            fileOf(context, pack.id).writeText(text)
            parsed
        }.getOrElse { ImportResult(null, listOf("写入失败：${it.message ?: "未知错误"}")) }
    }

    fun delete(context: Context, id: String): Boolean =
        runCatching { fileOf(context, id).delete() }.getOrDefault(false)

    /**
     * 另存为自定义副本（ADR-274 A16）。
     *
     * 以**原文**为基底改 id / 名称 / 版本，再走 [importPack] 同一套校验落盘 ——
     * 不复用 `ThemePackData` 反向序列化：那会丢掉 shadows / meta 等未建模字段（有损）。
     * 内置包读 `assets/themes/<id>.theme.json`（生成器随包产出原文）。
     */
    fun saveAsCopy(context: Context, packId: String): ImportResult {
        val raw = if (packId.startsWith("builtin.")) readBuiltinJson(context, packId)
        else readText(context, packId)
        if (raw == null) return ImportResult(null, listOf("找不到主题源文件：$packId"))

        val root = runCatching { JSONObject(raw) }.getOrElse {
            return ImportResult(null, listOf("源文件不是合法 JSON"))
        }
        val base = packId.substringAfter('.').take(30)
        root.put("id", uniqueUserId(context, "user.$base-copy"))
        val name = root.optJSONObject("name") ?: JSONObject().also { root.put("name", it) }
        name.put("zh-CN", name.optString("zh-CN", base) + "（副本）")
        if (name.has("en")) name.put("en", name.optString("en") + " (copy)")
        root.put("version", "1.0.0")
        return importPack(context, root.toString(2))
    }

    /** 内置包原文（assets；缺失返回 null，不抛错）。 */
    private fun readBuiltinJson(context: Context, id: String): String? = runCatching {
        context.assets.open("themes/$id.theme.json").bufferedReader().use { it.readText() }
    }.getOrNull()

    /** 生成不冲突的 user.* id（`-2`、`-3` …；超长时先截断基底）。 */
    private fun uniqueUserId(context: Context, base: String): String {
        val existing = installedIds(context).toSet()
        if (base !in existing) return base
        var i = 2
        while ("$base-$i" in existing) i += 1
        return "$base-$i"
    }

    // ── 校验 ──────────────────────────────────────────────────────────

    /** 结构 + 值 + 对比度校验；成功返回稀疏 [ThemePackData]（缺键由 ThemeRegistry 回落基底）。 */
    fun parse(text: String): ImportResult {
        if (text.toByteArray().size > MAX_PACK_BYTES) return ImportResult(null, listOf("主题包超过 64KB"))
        val root = runCatching { JSONObject(text) }.getOrElse {
            return ImportResult(null, listOf("文件不是合法 JSON"))
        }
        val errors = mutableListOf<String>()
        val warnings = mutableListOf<String>()

        if (root.optInt("schemaVersion", -1) != 1) errors += "schemaVersion 必须为 1"
        val id = root.optString("id")
        if (!ID_RE.matches(id)) errors += "id 必须是 user.* 命名空间（小写字母/数字/连字符）"
        val version = root.optString("version")
        if (!SEMVER_RE.matches(version)) errors += "version 必须是 semver（x.y.z）"
        val nameObj = root.optJSONObject("name")
        if (nameObj?.optString("zh-CN").isNullOrBlank()) errors += "name[\"zh-CN\"] 必填"

        val modes = root.optJSONObject("modes")
        if (modes == null) errors += "modes 必填"

        val light = mutableMapOf<String, Rgba>()
        val dark = mutableMapOf<String, Rgba>()
        if (modes != null) {
            for ((modeKey, target) in listOf("light" to light, "dark" to dark)) {
                val seg = modes.optJSONObject(modeKey) ?: continue
                val colors = seg.optJSONObject("colors")
                if (colors != null) {
                    for (key in colors.keys()) {
                        if (key !in BuiltinThemes.validColorKeys) {
                            errors += "modes.$modeKey.colors 未知键：$key"
                            continue
                        }
                        val value = colors.optString(key)
                        val parsed = parseRgba(value)
                        if (parsed == null) errors += "modes.$modeKey.colors.$key 值非法：$value"
                        else target[key] = parsed
                    }
                }
                val shadows = seg.optJSONObject("shadows")
                if (shadows != null) {
                    for (key in shadows.keys()) {
                        if (key !in BuiltinThemes.validShadowKeys) errors += "modes.$modeKey.shadows 未知键：$key"
                        else if (FORBIDDEN.containsMatchIn(shadows.optString(key))) {
                            errors += "modes.$modeKey.shadows.$key 值非法"
                        }
                    }
                }
            }
        }

        val visual = root.optJSONObject("visual")
        val radius = (visual?.optDouble("radiusScale", 1.0) ?: 1.0).toFloat()
        val motion = (visual?.optDouble("motionScale", 1.0) ?: 1.0).toFloat()
        val font = visual?.optString("fontFamily", "harmony") ?: "harmony"
        if (font !in setOf("harmony", "system", "serif", "mono")) {
            errors += "visual.fontFamily 必须是 harmony/system/serif/mono"
        }

        if (errors.isEmpty()) {
            checkContrast("light", light, isDark = false, errors, warnings)
            // 即使包只写 light，暗色段也可能因「半段覆盖」产生低对比 —— 与 Web 一样两段都检
            checkContrast("dark", dark, isDark = true, errors, warnings)
        }

        if (errors.isNotEmpty()) return ImportResult(null, errors, warnings)

        val zh = nameObj?.optString("zh-CN") ?: ""
        return ImportResult(
            ThemePackData(
                id = id,
                nameZh = zh,
                nameEn = nameObj?.optString("en", zh) ?: zh,
                lightColors = light.mapValues { (_, v) -> v.toColor() },
                darkColors = dark.mapValues { (_, v) -> v.toColor() },
                radiusScale = radius.coerceIn(0.5f, 1.5f),
                motionScale = motion.coerceIn(0f, 1.5f),
            ),
            emptyList(),
            warnings,
        )
    }

    // ── 对比度（与 Web §6.3 同阈值）───────────────────────────────────

    private fun checkContrast(
        mode: String,
        overrides: Map<String, Rgba>,
        isDark: Boolean,
        errors: MutableList<String>,
        warnings: MutableList<String>,
    ) {
        val base = ThemeRegistry.baseColors(isDark).mapValues { (_, c) -> c.toRgba() }
        val resolved = base + overrides

        for (fgKey in listOf("textPrimary", "textSecondary")) {
            for (bgKey in listOf("background", "surface")) {
                val fg = resolved[fgKey] ?: continue
                val bg = resolved[bgKey] ?: continue
                val ratio = contrastOn(fg, bg)
                if (ratio.isNaN()) continue
                if (ratio < CONTRAST_TEXT_MIN) {
                    errors += "$mode: $fgKey 对 $bgKey 对比度 ${fmt(ratio)}:1 < ${fmt(CONTRAST_TEXT_MIN)}:1"
                }
            }
        }

        // 辅助信息 / 非文本：告警不阻断
        resolved["textTertiary"]?.let { fg ->
            resolved["background"]?.let { bg ->
                val r = contrastOn(fg, bg)
                if (!r.isNaN() && r < CONTRAST_UI_MIN) warnings += "$mode: textTertiary 对比度 ${fmt(r)}:1 偏低"
            }
        }
        resolved["divider"]?.let { fg ->
            resolved["background"]?.let { bg ->
                val r = contrastOn(fg, bg)
                if (!r.isNaN() && r < CONTRAST_BORDER_MIN) warnings += "$mode: divider 对比度 ${fmt(r)}:1 偏低"
            }
        }

        // 主色系上的文字（黑/白择优）：≥3 阻断、3–4.5 告警
        for (key in listOf("primary", "accent", "error", "success", "warning")) {
            val bg = resolved[key] ?: continue
            val best = bestInkRatio(bg)
            if (best.isNaN()) continue
            if (best < CONTRAST_UI_MIN) {
                errors += "$mode: $key 上文字最佳对比度 ${fmt(best)}:1 < ${fmt(CONTRAST_UI_MIN)}:1"
            } else if (best < CONTRAST_UI_WARN) {
                warnings += "$mode: $key 上文字对比度 ${fmt(best)}:1（未达 AA 正文 4.5，仅满足大字号/UI）"
            }
        }
    }

    private fun fmt(v: Double): String = String.format("%.2f", v)

    private fun contrastOn(fg: Rgba, bg: Rgba): Double {
        val flatBg = if (bg.a >= 1f) bg else composite(bg, Rgba(255, 255, 255, 1f))
        return contrast(composite(fg, flatBg), flatBg)
    }

    private fun bestInkRatio(bg: Rgba): Double {
        val flat = if (bg.a >= 1f) bg else composite(bg, Rgba(255, 255, 255, 1f))
        return max(contrast(Rgba(255, 255, 255, 1f), flat), contrast(Rgba(0, 0, 0, 1f), flat))
    }

    private fun composite(fg: Rgba, bg: Rgba): Rgba = Rgba(
        r = (fg.r * fg.a + bg.r * (1 - fg.a)).roundToInt(),
        g = (fg.g * fg.a + bg.g * (1 - fg.a)).roundToInt(),
        b = (fg.b * fg.a + bg.b * (1 - fg.a)).roundToInt(),
        a = 1f,
    )

    private fun contrast(a: Rgba, b: Rgba): Double {
        val la = relativeLuminance(a)
        val lb = relativeLuminance(b)
        val hi = max(la, lb)
        val lo = min(la, lb)
        return (hi + 0.05) / (lo + 0.05)
    }

    private fun relativeLuminance(c: Rgba): Double {
        fun ch(v: Int): Double {
            val x = v / 255.0
            return if (x <= 0.03928) x / 12.92 else ((x + 0.055) / 1.055).pow(2.4)
        }
        return 0.2126 * ch(c.r) + 0.7152 * ch(c.g) + 0.0722 * ch(c.b)
    }

    // ── 颜色解析 ──────────────────────────────────────────────────────

    /** `#RRGGBB` / `rgba(r,g,b,a)`（与 Web `isSafeColorValue` 同口径） */
    private fun parseRgba(value: String): Rgba? {
        val v = value.trim()
        if (v.isEmpty() || v.length > 64 || FORBIDDEN.containsMatchIn(v)) return null
        if (HEX_RE.matches(v)) {
            return Rgba(
                r = v.substring(1, 3).toInt(16),
                g = v.substring(3, 5).toInt(16),
                b = v.substring(5, 7).toInt(16),
                a = 1f,
            )
        }
        val m = RGBA_RE.matchEntire(v) ?: return null
        return Rgba(
            r = m.groupValues[1].toInt().coerceIn(0, 255),
            g = m.groupValues[2].toInt().coerceIn(0, 255),
            b = m.groupValues[3].toInt().coerceIn(0, 255),
            a = (m.groupValues[4].takeIf { it.isNotEmpty() }?.toFloat() ?: 1f).coerceIn(0f, 1f),
        )
    }

    private data class Rgba(val r: Int, val g: Int, val b: Int, val a: Float) {
        fun toColor(): Color = Color(AndroidColor.argb((a * 255).roundToInt().coerceIn(0, 255), r, g, b))
    }

    private fun Color.toRgba(): Rgba {
        val argb = toArgb()
        return Rgba(
            r = (argb shr 16) and 0xFF,
            g = (argb shr 8) and 0xFF,
            b = argb and 0xFF,
            a = ((argb ushr 24) and 0xFF) / 255f,
        )
    }
}
