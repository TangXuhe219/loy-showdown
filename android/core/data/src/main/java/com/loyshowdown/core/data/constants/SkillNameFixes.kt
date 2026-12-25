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

    /**
     * 旧本地 id → 协议 id（2026-12-03 · DBT-DATA-086 / issue #50）。
     *
     * 7999xxx 是旧图鉴/内测 id 段（pak 里多数不存在），但旧队伍、学习面、历史阵容码仍在用；
     * 逐字段核对确认与当前协议 id 的同名行**内容完全等价**，可单向收敛。
     * 阵容码导入/导出、队伍加载、学习面 picker 统一过本表（导出禁写旧 id）。
     *
     * 纪律：只列已逐字段核对等价的映射；Web 同表 `skillNameFixes.ts`（L1-012 同名同义）。
     */
    private val ID_REMAP: Map<Int, Int> = mapOf(
        7999108 to 7180160, // 贪婪
        7999109 to 7150370, // 超声波
        7999110 to 7140340, // 驱赶
        7999111 to 7180390, // 纺纱
        7999112 to 7050490, // 沉溺
        7999113 to 7170290, // 撞鬼
        7999114 to 7030560, // 养分回流
        7999115 to 7120300, // 毒肽
        7999116 to 7120270, // 溶解
        7999117 to 7080460, // 沙石阵
        7999123 to 7090430, // 冷凝
        7999125 to 7040630, // 花火
        7999126 to 7170300, // 入梦
        7999134 to 7160380, // 加油
        7999148 to 7130330, // 振翅
        7999155 to 7090440, // 寒潮
        7999158 to 7090470, // 打喷嚏
        7999160 to 7070280, // 微型斥候
        7999164 to 7070250, // 减压阀
        7999166 to 7110450, // 通电
        7999184 to 7070290, // 过山车
    )

    /** 协议 id → 旧本地 id 列表（无旧 id = 空；用于学习面/服务端旧键空间兼容查询）。 */
    private val LEGACY_IDS_BY_CANONICAL: Map<Int, List<Int>> = buildMap<Int, MutableList<Int>> {
        for ((oldId, newId) in ID_REMAP) {
            getOrPut(newId) { mutableListOf() }.add(oldId)
        }
    }

    /** 旧本地技能 id → 协议 id（未命中原样返回；0/负数保持 0）。 */
    fun canonicalGameId(id: Int): Int {
        if (id <= 0) return 0
        return ID_REMAP[id] ?: id
    }

    /** 归一到某协议 id 的旧本地 id 列表（按映射表声明序；无旧 id 为空）。 */
    fun legacyGameIdsOf(canonicalId: Int): List<Int> =
        if (canonicalId <= 0) emptyList() else LEGACY_IDS_BY_CANONICAL[canonicalId] ?: emptyList()

    /**
     * 协议 id → 服务端旧键空间 id（2026-12-25 补）。
     *
     * 客户端技能目录/队伍/评分统一用协议 id，但服务端 `skill_scores.json` / `skill_feedback`
     * 记录仍按旧 7999xxx 建键（DBT-DATA-086 B2 数据迁移待落）——调服务端技能反馈接口前
     * 映回旧 id；输入本身是旧 id（每日推题条目）时原样返回。
     */
    fun legacyApiId(id: Int): Int {
        if (id <= 0) return 0
        return LEGACY_IDS_BY_CANONICAL[id]?.firstOrNull() ?: id
    }

    /** 技能 id 列表归一 + 按归一后 id 去重（保序；用于学习面/picker）。 */
    fun canonicalGameIdList(ids: List<Int>): List<Int> {
        val out = LinkedHashSet<Int>()
        for (raw in ids) {
            val id = canonicalGameId(raw)
            if (id > 0) out.add(id)
        }
        return out.toList()
    }
}
