package com.loyshowdown.app.overlay

import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.remember
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import com.loyshowdown.app.R
import com.loyshowdown.core.ui.theme.LoyPalette
import com.loyshowdown.core.ui.theme.Tokens

/**
 * PVE 野怪卡（ADR-288 §八 / B44 呈现层）。
 *
 * ## 数据来源与边界
 *
 * `OverlayState.wildJson` = Rust `wild_units_payload_json` 原样透传
 * （`{"current":[...],"previous":[...]}`），采集侧与桌面**同一函数**抽取。
 * 本文件只做解析与排版，**不补值**：
 * - `natureState == "known"` ⇒ 名字；`"suspect"` ⇒ 「名字（待核对）」（变种 + f7=30 双语义，
 *   见 Rust `WildUnit::nature_confidence`）；`unknown` 或名字缺失 ⇒ 「未定」；
 * - `heightPercent/weightPercent/voice/maxHp == null` ⇒ 展示「—」；
 * - 两数组都空 ⇒ 整块不渲染（PVP 局不占版面）。
 *
 * ## 与桌面的形态差异（已登记）
 *
 * Windows 是独立不透明小窗（`WildcardWindow`）；Android 放在面板顶部作为一条
 * 常驻卡片——独立小窗需要另一套 WindowManager 生命周期（L5 多窗管理再做），
 * 本批先保证**信息可见**，不新建窗口。
 */
internal data class WildCardUi(
    val name: String,
    val level: Int?,
    /**
     * 已可信的性格名；null = 未定（必须显示「未定」，不得回落到 id/数字）。
     * `suspect` 时也有值（Rust 契约已给名字），由 UI 追加「（待核对）」。
     */
    val natureName: String?,
    /** `known` / `suspect` / `unknown`（Rust 派生）。 */
    val natureState: String,
    val variant: Boolean,
    val heightPercent: Long?,
    val weightPercent: Long?,
    val heightCm: Long?,
    val weightG: Long?,
    val voice: Long?,
    val maxHp: Long?,
)

internal data class WildCardPair(
    val current: List<WildCardUi>,
    val previous: List<WildCardUi>,
) {
    val hasContent: Boolean get() = current.isNotEmpty() || previous.isNotEmpty()

    /** 优先展示当前；当前为空时展示「上一只」（清空后仍可核对，桌面同语义）。 */
    val display: List<WildCardUi> get() = current.ifEmpty { previous }
    val showingPrevious: Boolean get() = current.isEmpty() && previous.isNotEmpty()
}

/** 解析 `wildJson`；空/坏 JSON ⇒ null（调用方不渲染，不报警）。 */
internal fun parseWildCards(json: String): WildCardPair? {
    if (json.isBlank()) return null
    return runCatching {
        val root = org.json.JSONObject(json)
        WildCardPair(
            current = units(root.optJSONArray("current")),
            previous = units(root.optJSONArray("previous")),
        )
    }.getOrNull()
}

private fun units(arr: org.json.JSONArray?): List<WildCardUi> {
    if (arr == null) return emptyList()
    val out = ArrayList<WildCardUi>(arr.length())
    for (i in 0 until arr.length()) {
        val o = arr.optJSONObject(i) ?: continue
        val name = o.optString("name").takeIf { it.isNotBlank() } ?: continue
        out += WildCardUi(
            name = name,
            level = o.optInt("level", 0).takeIf { it > 0 },
            natureName = o.optString("natureName").takeIf { it.isNotBlank() && it != "null" },
            natureState = o.optString("natureState", "unknown"),
            variant = o.optBoolean("variant", false),
            heightPercent = o.optLongOrNull("heightPercent"),
            weightPercent = o.optLongOrNull("weightPercent"),
            heightCm = o.optLongOrNull("heightCm"),
            weightG = o.optLongOrNull("weightG"),
            voice = o.optLongOrNull("voice"),
            maxHp = o.optLongOrNull("maxHp"),
        )
    }
    return out
}

/** `null`/缺失/0 都视为「无值」——0 不是合法的身高体重，按 L1-019 不展示成 0。 */
private fun org.json.JSONObject.optLongOrNull(key: String): Long? {
    if (!has(key) || isNull(key)) return null
    val v = optLong(key, 0L)
    return v.takeIf { it > 0L }
}

@Composable
internal fun WildCardSection(state: OverlayState, palette: LoyPalette) {
    // 每拍只重新解析当 JSON 变化时（1s 一次推送，但内容通常稳定）。
    val pair = remember(state.wildJson) { parseWildCards(state.wildJson) } ?: return
    if (!pair.hasContent) return
    Column(
        modifier = Modifier
            .fillMaxWidth()
            .clip(RoundedCornerShape(Tokens.Radius.Sm))
            .background(palette.warningBg.copy(alpha = 0.9f))
            .padding(horizontal = Tokens.Spacing.Sm, vertical = Tokens.Spacing.Xs),
        verticalArrangement = Arrangement.spacedBy(Tokens.Spacing.Micro),
    ) {
        Row(
            modifier = Modifier.fillMaxWidth(),
            horizontalArrangement = Arrangement.spacedBy(Tokens.Spacing.Xs),
        ) {
            Text(
                text = stringResource(R.string.overlay_wild_title),
                style = MaterialTheme.typography.bodySmall,
                fontWeight = FontWeight.Bold,
                color = palette.warning,
            )
            if (pair.showingPrevious) {
                Text(
                    text = stringResource(R.string.overlay_wild_previous),
                    style = MaterialTheme.typography.bodySmall,
                    color = palette.textTertiary,
                )
            }
        }
        pair.display.forEach { unit ->
            Text(
                text = buildString {
                    append(unit.name)
                    unit.level?.let { append(" Lv").append(it) }
                    if (unit.variant) append(" · ").append(stringResource(R.string.overlay_wild_variant))
                },
                style = MaterialTheme.typography.bodySmall,
                fontWeight = FontWeight.Bold,
                color = palette.textPrimary,
                maxLines = 1,
                overflow = TextOverflow.Ellipsis,
            )
            WildRow(
                label = stringResource(R.string.overlay_wild_nature),
                value = natureText(unit),
                dim = unit.natureState != "known",
                palette = palette,
            )
            WildRow(
                label = stringResource(R.string.overlay_wild_height),
                value = percentLabel(unit.heightPercent),
                dim = unit.heightPercent == null,
                palette = palette,
            )
            WildRow(
                label = stringResource(R.string.overlay_wild_weight),
                value = percentLabel(unit.weightPercent),
                dim = unit.weightPercent == null,
                palette = palette,
            )
            WildRow(
                label = stringResource(R.string.overlay_wild_voice),
                value = unit.voice?.toString() ?: DASH,
                dim = unit.voice == null,
                palette = palette,
            )
            WildRow(
                label = stringResource(R.string.overlay_wild_max_hp),
                value = unit.maxHp?.toString() ?: DASH,
                dim = unit.maxHp == null,
                palette = palette,
            )
        }
    }
}

@Composable
private fun natureText(unit: WildCardUi): String = when {
    unit.natureName == null -> stringResource(R.string.overlay_wild_undetermined)
    // 变种 + f7=30：协议值可能是真值、也可能是占位 ⇒ 上屏但标注待核对（与 Windows 端同文案）。
    unit.natureState == "suspect" ->
        "${unit.natureName}（${stringResource(R.string.overlay_wild_nature_pending)}）"
    else -> unit.natureName
}

@Composable
private fun WildRow(label: String, value: String, dim: Boolean, palette: LoyPalette) {
    Row(
        modifier = Modifier.fillMaxWidth(),
        horizontalArrangement = Arrangement.spacedBy(Tokens.Spacing.Xs),
    ) {
        Text(
            text = label,
            style = MaterialTheme.typography.bodySmall,
            color = palette.textTertiary,
        )
        Text(
            text = value,
            style = MaterialTheme.typography.bodySmall,
            color = if (dim) palette.textTertiary else palette.textPrimary,
        )
    }
}

private const val DASH = "—"

private fun percentLabel(value: Long?): String = value?.let { "$it%" } ?: DASH
