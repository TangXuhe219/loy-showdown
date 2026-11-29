package com.loyshowdown.core.ui.components.battle

/**
 * 增益减益 chip 的数据载体（对战 UI 共用：在线对战 / 本地 AI / 左右互搏）。
 *
 * 定义在共享组件层（core/ui），避免 feature 层各自造同构类型（L1-016 / L2-011）。
 *
 * - [label]：属性名（「物攻」「速度」…；引擎 `stat_buff_to_json.label`）
 * - [stacks]：层数
 * - [kind]：buff / debuff / permanent / other（着色）
 * - [display]：**展示文本**（「物攻+100%」等规范写法，引擎换算，2026-09-21 新增）
 *   缺省 null = 旧快照 / 旧服务端未下发 → 渲染端回退「label+stacks」自组装。
 *   客户端**禁止**自行把层数换算成百分比（数值口径单一真相源 = Rust Core，L1-018）。
 */
data class BattleStatBuffUi(
    val label: String,
    val stacks: Int,
    val kind: String,
    val display: String? = null,
)
