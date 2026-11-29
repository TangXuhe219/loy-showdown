package com.loyshowdown.core.data.model

/**
 * 术语富文本标记 → 纯文本（搜索匹配用；展示仍走 TermRichText 富渲染）。
 *
 * 官方描述正文含可点击名词标记与样式标记，两种形态：
 * - `<desc_id=1001>中毒</>`：术语引用（点名词弹出术语解释）
 * - `<span color=…#猴麦仔</>` 等样式标记
 *
 * 口径与 Web `data/termGlossary.ts#stripTermMarkup` **逐字一致**（`replace(/<[^>]*>/g,'')`
 * ⇄ `Regex("<[^>]*>")`），保证同一术语描述在两端可搜到的关键词相同（L1-012 同名同义契约，ADR-121）。
 *
 * 历史：Android 侧原有两个局部实现——`TraitRatingViewModel.stripTermMarkup` 只匹配
 * `<desc_id=N>x</>` / `<term_uid=x>x</>` 两种成对形态，术语页搜索则完全没剥标记
 *（会把 `<desc_id=3010>` 这类标记文本也当关键词命中面）。ADR-121 起收敛到本对象。
 *
 * ✅ 符合 L1-012（跨语言同名同义契约）、L1-016（唯一实现）
 */
object TermMarkupText {

    private val TAG = Regex("<[^>]*>")

    /** 剥除全部富文本标记，保留标记之间的正文。 */
    fun strip(text: String): String = if (text.isEmpty()) text else TAG.replace(text, "")
}
