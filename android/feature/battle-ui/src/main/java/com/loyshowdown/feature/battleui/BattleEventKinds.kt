package com.loyshowdown.feature.battleui

/**
 * 回合行动行白名单（ADR-388 · 用户 2026-11-23 三问拍板）。
 * 与 Web `ROUND_ACTION_KINDS`（battleBannerLines.ts）同名同义（跨端契约）。
 *
 * - 保留：共鸣魔法 / 技能 / 伤害 / 换人 / 阵亡 / 复活 / 首领化 / 形态变化；
 * - 过滤：阶段头、持续伤害跳伤（status_tick，用户拍板不保留）、状态附加/清除、
 *   属性等级变化、特性触发、印记、天气、骰子等细节。
 *
 * 白名单收窄**不重排行号**：横幅揭示 atMs 仍按「过滤 phase_start 后的事件下标」计，
 * 细节事件继续占行号，否则会与动效计划错拍（`BattleMotionPlan.row`）。
 */
internal val ROUND_ACTION_KINDS = setOf(
    "damage",
    "skill_used",
    "resonance",
    "switch",
    "faint",
    "revive",
    "leader_transform",
    "form_transform",
)
