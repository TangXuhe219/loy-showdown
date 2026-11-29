package com.loyshowdown.core.data.model

/**
 * ADR-303 D1：展示名「名（形态）」拆分（纯函数，零 IO）——形态级头像解析的前置。
 *
 * 服务端 `/analytics/teams` 的 `pet_names` 是 `display_label` 合成名（`conf_form_map.rs:232`
 * 产出 `名（形态）`）；Android 头像链 `PetHeadImage` 需要 `(petName, formName)` 两段才能
 * 命中形态级资源（`PetHeadAssetMap.getByFormName`）。**禁止**让 `normalizeNameForLookup`
 * 去剥括号——会把「化蝶（奇丽花的样子）」错映射到 default 形态资源。
 *
 * 规则（镜像 Web `petCatalog.ts::petAvatarUrlByDisplayName`，L1-016）：
 * - 只认**结尾**的全角括号 `（…）`；
 * - 括号在开头（idx=0）或形态段为空 ⇒ 不拆分，整串按物种名处理；
 * - 无括号 ⇒ `(原名, null)`。
 *
 * ✅ 符合 L2-004（纯函数，可脱离平台单测）
 */
object PetDisplayName {

    /** `名（形态）` → `名` + `形态`；无形态标签时 form 为 null。 */
    fun split(displayName: String): Pair<String, String?> {
        val trimmed = displayName.trim()
        if (!trimmed.endsWith("）")) return trimmed to null
        val idx = trimmed.lastIndexOf('（')
        if (idx <= 0) return trimmed to null
        val base = trimmed.substring(0, idx).trim()
        val form = trimmed.substring(idx + 1, trimmed.length - 1).trim()
        if (base.isEmpty() || form.isEmpty()) return trimmed to null
        return base to form
    }
}
