package com.loyshowdown.core.data.model

/**
 * 阵容码导出**完整文本**模板（ADR-065 D1，与 Web `exportLineupCode` 逐字符同形）。
 *
 * 输出形如：
 * ```text
 * ### 队名
 * # 魔法：愿力强化
 * #
 * # 机幕方舟：恶系血脉、{等价交换、倾泻、过山车、齿轮切开}
 * #
 * B~G6X~~~
 * #
 * #使用方法：复制全部内容，粘贴到游戏编队界面导入。
 * ```
 *
 * 两条硬约束（ADR-065 §1.2 / §1.3）：
 * 1. **除码行外每一行都以 `#` 开头** —— 三端解码头统一按「丢弃空行与 `#` 行、其余行拼接为码」
 *    解析；未注释的说明行会被拼进码体，使整码不可导入（历史 P0）；
 * 2. [remarks] 必须与码内槽位**一一对应**且同序 —— 备注是导入侧按名兜底（自愈）的唯一
 *    期望名来源，多写/少写一行都会让后续精灵按名兜底整体错位。
 *
 * ✅ 符合 L1-016（模板单点，Android 侧唯一实现）、L2-004（纯函数可独立单测）。
 */
object LineupExportText {

    /** 收尾说明行文案（与 Web i18n 键 `lineup_code_usage_hint` 同文案同义）。 */
    const val USAGE_HINT: String = "使用方法：复制全部内容，粘贴到游戏编队界面导入。"

    /**
     * 组装导出文本。
     *
     * @param teamName 队伍名（`### ` 后内容；空白时仍保留该行，与游戏原生形态一致）
     * @param magicName 共鸣魔法展示名（null / 空白 = 该队伍未选魔法 → 省略魔法行）
     * @param remarks 精灵备注行（已含行首 `#`，与码内槽位同序同数）
     * @param code 纯阵容码（唯一一行不以 `#` 开头的内容）
     */
    fun build(
        teamName: String,
        magicName: String?,
        remarks: List<String>,
        code: String,
    ): String = buildString {
        append("### ").append(teamName).append('\n')
        if (!magicName.isNullOrEmpty()) append("# 魔法：").append(magicName).append('\n')
        append("#\n")
        remarks.forEach { append(it).append('\n') }
        append("#\n").append(code).append('\n')
        append("#\n").append("#").append(USAGE_HINT)
    }
}
