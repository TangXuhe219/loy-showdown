package com.loyshowdown.core.data.model

import org.json.JSONArray

/**
 * 术语名词解释数据类。
 *
 * 对应 Rust core 中 TermRow 结构体（seed_rust.db term_glossaries 表）。
 * 属性命名采用驼峰式，与 Rust 端 snake_case 通过 UniFFI 自动转换。
 *
 * @param id 主键
 * @param term 术语名称（如"中毒"、"灼烧"）
 * @param definition 术语定义/描述（含 `<desc_id=xxx>` 标记，由客户端渲染）
 * @param category 分类（如 "status"、"world"、"mechanic"）
 * @param uid 原始 uid（如 'desc_1001'，用于反向查找关联）
 * @param displayGroup 展示分组（mark/buff/debuff/weather/other）
 * @param isRealTerm 是否为 PVP 真实名词（true=真实，false=PVE 专用）
 * @param alias 别名列表（来自数据库 alias JSON 数组的解析）
 * @param relatedUids 相关术语 uid 列表（来自数据库 related_uids JSON 数组的解析）
 * @param iconPath 图标资源路径
 * @param officialDescId 官方术语编号（= 正文标记 `<desc_id=N>` 的 N）。
 *        技能 / 精灵描述里的可点击名词标记 **100% 使用 `<desc_id=N>` 形态**
 *        （而非 `<term_uid=...>`），客户端按该字段反查术语弹解释；
 *        旧库 / 增量包可能为空（null），此时该名词点不出解释。
 */
data class TermGlossary(
    val id: Int,
    val term: String,
    val definition: String,
    val category: String,
    val uid: String,
    val displayGroup: String,
    val isRealTerm: Boolean,
    val alias: List<String> = emptyList(),
    val relatedUids: List<String> = emptyList(),
    val iconPath: String = "",
    // ── i18n 英文列（ADR-010，为空则回退中文列） ──
    val termEn: String = "",
    val definitionEn: String = "",
    val aliasEn: List<String> = emptyList(),
    /** 官方术语编号（= `<desc_id=N>` 的 N），供按 desc_id 反查术语使用。 */
    val officialDescId: Long? = null,
) {
    // ── i18n 显示辅助 ──

    /** 按当前语言返回术语名称。 */
    fun displayName(lang: String): String =
        if (lang.startsWith("en") && termEn.isNotEmpty()) termEn else term

    /** 按当前语言返回术语定义。 */
    fun displayDefinition(lang: String): String =
        if (lang.startsWith("en") && definitionEn.isNotEmpty()) definitionEn else definition

    /** 按当前语言返回别名列表。 */
    fun displayAlias(lang: String): List<String> =
        if (lang.startsWith("en") && aliasEn.isNotEmpty()) aliasEn else alias

    companion object {
        /**
         * 从 UniFFI TermRow 转换为应用模型。
         *
         * alias 和 relatedUids 为 JSON 数组字符串，在此解析为 Kotlin List。
         */
        fun fromTermRow(row: uniffi.loy_showdown_ffi.TermRow): TermGlossary {
            val aliasList = try {
                val arr = JSONArray(row.alias)
                (0 until arr.length()).map { arr.getString(it) }
            } catch (_: Exception) { emptyList() }

            val relatedList = try {
                val arr = JSONArray(row.relatedUids)
                (0 until arr.length()).map { arr.getString(it) }
            } catch (_: Exception) { emptyList() }

            return TermGlossary(
                id = row.id,
                term = row.term,
                definition = row.definition,
                category = row.category,
                uid = row.uid,
                displayGroup = row.displayGroup,
                isRealTerm = row.isRealTerm,
                alias = aliasList,
                relatedUids = relatedList,
                iconPath = row.iconPath,
                // i18n 英文列（ADR-010）
                termEn = row.termEn,
                definitionEn = row.definitionEn,
                aliasEn = try {
                    val arr = JSONArray(row.aliasEn)
                    (0 until arr.length()).map { arr.getString(it) }
                } catch (_: Exception) { emptyList() },
                // 官方术语编号（正文标记 <desc_id=N> 反查用；旧库/增量包可能为 null）
                officialDescId = row.officialDescId,
            )
        }
    }
}