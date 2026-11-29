package com.loyshowdown.core.ui.components

import com.google.gson.JsonParser

/**
 * Quill Delta JSON（`{"ops":[...]}`）→ 纯文本摘要（对齐 Web `deltaToPlainText` 口径，2026-10-27）。
 *
 * 背景：阵容描述在发布时编码为 Delta JSON（Web TeamEditPage / Android TeamEditViewModel
 * 发布链路同构），广场卡若直接裸渲染即整段 JSON 乱码（2026-10-27 用户实测）。
 * 列表摘要只串联文本 insert；game 资源引用以展示文本补齐（displayName 优先，否则 name，
 * 复用 [parseGameEmbedDisplay]），最后空白压缩为单空格。
 *
 * 返回 null = 非 Delta JSON（旧数据纯文本）或解析失败，调用方按原文展示；
 * 解析成功但文本为空返回空串（正确呈现「空描述」，禁止回退到原始 JSON）。
 *
 * ✅ 符合 L2-004（纯函数可单测）、L2-011（与 Web deltaToPlainText 同口径，禁止散落复制）
 */
fun deltaToPlainText(contentJson: String?): String? {
    if (contentJson.isNullOrBlank()) return null
    val root = runCatching { JsonParser.parseString(contentJson) }.getOrNull() ?: return null
    if (!root.isJsonObject) return null
    val ops = root.asJsonObject.get("ops")?.takeIf { it.isJsonArray }?.asJsonArray ?: return null
    val sb = StringBuilder()
    for (op in ops) {
        val obj = op.takeIf { it.isJsonObject }?.asJsonObject ?: continue
        val insert = obj.get("insert") ?: continue
        if (insert.isJsonPrimitive && insert.asJsonPrimitive.isString) {
            sb.append(insert.asString)
        } else if (insert.isJsonObject) {
            val game = insert.asJsonObject.get("game")?.takeIf { it.isJsonObject }?.asJsonObject
            if (game != null) sb.append(parseGameEmbedDisplay(game) ?: "")
        }
    }
    return sb.toString().replace(Regex("\\s+"), " ").trim()
}
