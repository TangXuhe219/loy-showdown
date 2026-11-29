package com.loyshowdown.core.data.model.online

import org.json.JSONObject

/**
 * 技能机制字段的引擎上报 JSON 助手（单点实现，供三处技能→快照/契约转换共用）。
 *
 * 背景（2026-09-21）：本地对战（`DebugBattleViewModel.buildSkillsJson`）、
 * 悬浮助手（`FloatingBattleEngineManager.buildSkillsJson`）与联机
 * （`OnlineTeamSpecBuilder.buildSkillSpec`）三处各自拼技能 JSON，字段语义必须一致
 * （L1-012 同名同义）。`qiao_bian_scope` 在 `Skill` 模型里是**JSON 字符串**
 * （种子库 `skills.qiao_bian_scope` 原样），需解析为对象再上报，故解析逻辑收敛到此处，
 * 避免三份重复实现（L2-011）。
 *
 * ✅ 符合 L1-003（纯数据映射）、L1-012（跨端同名同义）、L2-011（不复制粘贴）
 */
object SkillMechanicJson {

    /**
     * `skills.qiao_bian_scope`（JSON 字符串）→ 引擎契约对象。
     *
     * 返回 null（调用方跳过该键）的情形，全部等价于引擎侧「非巧变技能」：
     * - 空串 / 空白：数据侧未标巧变；
     * - 非法 JSON：数据异常，宁缺毋滥（L1-019 不静默放行错误值）。
     *
     * 注意：不在此处做字段白名单过滤——形状由数据侧
     * （`tools/backfill_skill_mechanic_flags.py`）与引擎
     * （`battle_core::QiaoBianScope` serde 默认值）共同保证。
     */
    fun parseQiaoBianScope(raw: String?): JSONObject? {
        if (raw.isNullOrBlank()) return null
        return runCatching { JSONObject(raw) }.getOrNull()
    }
}
