package com.loyshowdown.core.ui.components

import com.google.gson.JsonObject

/**
 * 游戏资源引用（game embed）数据契约（B58 · 欠账清单 §B58）。
 *
 * 文章正文 / 广场阵容描述（Quill Delta）里 insert 为 `{"game": {...}}` 的对象
 * 代表一条游戏资源引用（精灵/技能/属性/血脉/魔法/特性）。字段与取值对齐
 * Web `gameEmbed.ts` 的 `GameEmbedData`（单一真相源契约，L1-012）：
 *
 * ```
 * kind → 引用类型；n/f/ft/uid/e/t/d → name/formName/formType/formUid/element/bloodlineType/displayName
 * ```
 *
 * 兼容两种生产数据形态（[fromDelta]）：
 * ① 扁平 `{game:{kind,n,f,ft,uid,e,t,d}}`；
 * ② data 嵌套 `{game:{kind,data:{…}}}`（loyshowdown.com 真实文章实测形态，
 *    Web/Android 编辑器 `mdToDelta` 产物也是该形态）。
 *
 * 消费方：
 * 1. [ArticleContentRenderer] —— 渲染为行内「图标 + 名称」（B58 渲染升级）；
 * 2. feature 层 ViewModel —— `onGameEmbedClick` 导航解析（pet/skill 跳详情，对齐 Web deep-link）。
 *
 * ✅ 符合 L1-012（契约字段跨端一致）、L1-003（纯数据类，零业务）
 */
data class GameEmbedData(
    /** 引用类型：[KIND_PET]/[KIND_SKILL]/[KIND_TYPE]/[KIND_BLOODLINE]/[KIND_MAGIC]/[KIND_TRAIT]；未知值降级保留。 */
    val kind: String,
    /** 资源名（精灵名 / 技能名 / 属性英文名等）。 */
    val name: String = "",
    /** 形态名（首领化名 / 变体名），默认形态为空。 */
    val formName: String = "",
    /** 形态类型（default/variant/leader）。 */
    val formType: String = "",
    /** 稳定标识（宠物 = formUid；技能 = skillUid），缺失为空。 */
    val formUid: String = "",
    /** 属性（英文枚举名，type/bloodline 引用使用）。 */
    val element: String = "",
    /** 血脉类型（type/leader，bloodline 引用使用）。 */
    val bloodlineType: String = "",
    /** 外显名（非空时优先于 [name] 展示）。 */
    val displayName: String = "",
) {
    /** 展示文本：displayName 非空优先，否则 name（对齐 Web `gameEmbedDisplayText`）。 */
    val displayText: String get() = displayName.ifBlank { name }

    /** 是否有行内图标源（pet=小头像 / skill=技能图标 / type=属性图标；bloodline/magic/trait 及未知 kind 无图标源，仅名称降级，对齐 Web `iconUrlOf`）。 */
    val hasInlineIcon: Boolean
        get() = when (kind) {
            KIND_PET, KIND_SKILL -> true
            KIND_TYPE -> element.isNotBlank()
            else -> false
        }

    companion object {
        const val KIND_PET = "pet"
        const val KIND_SKILL = "skill"
        const val KIND_TYPE = "type"
        const val KIND_BLOODLINE = "bloodline"
        const val KIND_MAGIC = "magic"
        const val KIND_TRAIT = "trait"

        /**
         * 解析 insert 为 `{game:{...}}` 的资源引用（双形态兼容，对齐 Web `parseGameEmbed`）。
         *
         * kind/name/displayName 全空 → null（由调用方跳过，未知 kind 也降级保留）。
         * 扁平字段优先于 data 嵌套字段（同 Web `get`：direct 先于 nested）；
         * 只认字符串原始值（同 Web `typeof === 'string'`，数字/布尔按缺失处理）。
         */
        fun fromDelta(game: JsonObject): GameEmbedData? {
            val data = if (game.has("data") && game.get("data").isJsonObject) {
                game.getAsJsonObject("data")
            } else {
                null
            }

            fun get(key: String): String {
                game.get(key)?.takeIf { it.isJsonPrimitive && it.asJsonPrimitive.isString }?.let { return it.asString }
                data?.get(key)?.takeIf { it.isJsonPrimitive && it.asJsonPrimitive.isString }?.let { return it.asString }
                return ""
            }

            val kind = get("kind")
            val name = get("n")
            val displayName = get("d")
            if (kind.isEmpty() && name.isEmpty() && displayName.isEmpty()) return null
            return GameEmbedData(
                kind = kind,
                name = name,
                formName = get("f"),
                formType = get("ft"),
                formUid = get("uid"),
                element = get("e"),
                bloodlineType = get("t"),
                displayName = displayName,
            )
        }
    }
}
