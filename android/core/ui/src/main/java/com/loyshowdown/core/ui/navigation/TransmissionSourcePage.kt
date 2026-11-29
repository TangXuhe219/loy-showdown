package com.loyshowdown.core.ui.navigation

import android.net.Uri

/**
 * 传动模拟页「返回来源页」浮球 —— 来源页 key → 中文页名 映射。
 *
 * 背景（2026-09-14）：技能描述内的「传动」名词弹窗可跳转到传动模拟页；进入后页面右下角
 * 显示「返回{页面名}」浮球，点击原路返回来源页。来源页以单参 `from` 透传给传动页
 * （与 Web `TransmissionPage` 的 `?from=` 单参语义一致）。
 *
 * 为什么用「稳定 key」而非 Android 路由模板字符串：
 * Android Navigation 的路由模板含占位符与可选查询参数（如
 * `teams?teamId={teamId}&autoImport={autoImport}&tempLineup={tempLineup}&scanResult={scanResult}`），
 * 直接作为 key 既冗长又易随路由改造失效；此处以语义化稳定 key 承载「来源是哪一页」，
 * 单参 `from` 的语义与 Web 完全对齐（Web 传原始 path，Android 传稳定 key，仅取值形态不同）。
 *
 * 覆盖范围：会跳转到传动页的 **10 处**来源页 —— `p3-3` 原定 7 处（技能详情 / 精灵详情 /
 * 配置编辑 / 阵容编辑 / 配置详情 / 精灵图鉴 / 伤害计算）+ 2026-09-14 新增 2 处术语页
 * （术语图鉴 [TERM_GLOSSARY] / 术语详情 [TERM_DETAIL]）：术语描述文本内的「传动」名词弹窗
 * 同样给出跳转按钮，若不在来源页表内，从传动页返回时会丢浮球。
 * + 2026-09-30 新增 1 处阵容广场详情页（[PLAZA_LINEUP_DETAIL]，技能格点击弹详情浮层）。
 *
 * 注意：本映射只服务「浮球文案」；返回动作统一由 `NavController.popBackStack()` 完成，
 * 不依赖本 key 重建路由（无需还原具体参数）。
 */
object TransmissionSourcePages {

    /** 技能详情页（路由 `skill/{skillId}`）。 */
    const val SKILL_DETAIL = "skill_detail"

    /** 精灵详情页（路由 `pets/{petId}`）。 */
    const val PET_DETAIL = "pet_detail"

    /** 精灵配置编辑页（路由 `pet_build_edit/{buildId}`）。 */
    const val PET_BUILD_EDIT = "pet_build_edit"

    /** 阵容编辑页（路由 `teams?...`）。 */
    const val TEAM_EDIT = "team_edit"

    /** 精灵配置详情页（路由 `pet_build_detail/{buildId}`）。 */
    const val PET_BUILD_DETAIL = "pet_build_detail"

    /** 精灵图鉴列表页（路由 `pets`）。 */
    const val PET_LIST = "pet_list"

    /** 伤害计算器页（`DamageCalcScreen`，路由 `damage`，见 `LoyShowdownApp.kt`）。 */
    const val DAMAGE_CALC = "damage_calc"

    /** 效果名词（术语）图鉴列表页（路由 `terms`）。 */
    const val TERM_GLOSSARY = "term_glossary"

    /** 效果名词（术语）详情页（路由 `terms/{uid}`）。 */
    const val TERM_DETAIL = "term_detail"

    /** 阵容广场详情页（路由 `plaza_lineup_detail/{id}`；2026-09-30 技能格弹详情浮层新增）。 */
    const val PLAZA_LINEUP_DETAIL = "plaza_lineup_detail"

    /** key → 中文页名。 */
    private val ZH_NAMES: Map<String, String> = mapOf(
        SKILL_DETAIL to "技能详情",
        PET_DETAIL to "精灵详情",
        PET_BUILD_EDIT to "配置编辑",
        TEAM_EDIT to "阵容编辑",
        PET_BUILD_DETAIL to "配置详情",
        PET_LIST to "精灵图鉴",
        DAMAGE_CALC to "伤害计算",
        TERM_GLOSSARY to "名词图鉴",
        TERM_DETAIL to "名词详情",
        PLAZA_LINEUP_DETAIL to "阵容广场详情",
    )

    /**
     * 解析来源页中文名。
     *
     * @param from 来源页稳定 key（见本对象常量）
     * @return 命中的中文页名；未命中 / [from] 为 null 时返回 null（调用方据此降级为
     *         「不显示返回浮球」，避免出现「返回 null」类文案）
     */
    fun zhName(from: String?): String? = from?.let { ZH_NAMES[it] }
}

/**
 * 构造传动模拟页目标路由（供各来源页 `navController.navigate(...)` 使用）。
 *
 * 路由模板 = `transmission?form={form}&from={from}`（两个可选查询参数）。
 * - [form]：形态标识（统一传 form_uid），非空时携带 → 进入传动页即预选该形态；
 * - [from]：来源页稳定 key（见 [TransmissionSourcePages]），非空时携带 → 传动页显示返回浮球。
 *
 * 任一参数为空则省略该查询项；两者皆空时返回基础路由 `transmission`（等价于旧行为）。
 * 参数值经 URI 编码，避免 form_uid / key 中出现保留字符破坏路由解析。
 *
 * @return 可直接传给 `NavController.navigate()` 的路由字符串
 */
fun transmissionRoute(
    form: String? = null,
    from: String? = null,
): String {
    val query = buildList {
        if (!form.isNullOrBlank()) add("form=${Uri.encode(form)}")
        if (!from.isNullOrBlank()) add("from=${Uri.encode(from)}")
    }
    return if (query.isEmpty()) "transmission" else "transmission?" + query.joinToString("&")
}
