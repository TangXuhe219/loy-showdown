package com.loyshowdown.core.data.constants

/**
 * 技能名权威修正（2026-11-20 · 用户第 N 次报「振翅显示成虫蛊」）。
 *
 * 背景：`skills.json`（图鉴导出，随 data pack/seed DB 分发）与当前版本游戏
 * `SKILL_CONF.json` 存在 id 错位；同一 id 在图鉴里还是旧名，游戏内已是另一个技能。
 * 例：7130330 图鉴「虫蛊」/ 游戏「振翅」（真虫蛊 = 7130280）。
 *
 * 为什么在客户端兜底：技能名被阵容码、队伍编辑、协议面板多路消费，任何一路读旧
 * data pack/seed DB 都会把旧名上屏；等数据包重发无法解释「十个版本还在犯」。
 * 权威源仍是 `assets/seed_data/skills_game_conf.json`（由 pak SKILL_CONF 生成）。
 *
 * 纪律：只列**已确认错位**的 id（不是把所有图鉴名都换成游戏名；7999xxx 研发代号段
 * 不在此表）。Web 同表：`skillNameFixes.ts`（L1-012 同名同义）。
 */
object SkillNameFixes {
    private val FIXES: Map<Int, String> = mapOf(
        7070250 to "减压阀",
        7070280 to "微型斥候",
        7070290 to "过山车",
        7120270 to "溶解",
        7130330 to "振翅",
        7190280 to "超维投射",
        7200001 to "水刃",
    )

    /** id 命中修正表则返回权威名；否则保留调用方原名（不猜、不兜底成空）。 */
    fun canonical(id: Int, fallback: String): String = FIXES[id] ?: fallback
}
