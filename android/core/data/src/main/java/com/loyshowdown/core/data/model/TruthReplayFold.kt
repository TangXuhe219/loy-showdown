package com.loyshowdown.core.data.model

/**
 * 真值回放折叠（ADR-333 P3/B8a）——把服务端 `replay_facts/v1` 的**逐回合增量**还原成
 * 「每一回合的双方局面」。
 *
 * 规则与 Web `core/truthReplay.ts` **逐条同口径**（L1-016：规则只有一套语义，两端各一份
 * 语言实现但向量必须一致；Android 单测与 Web 单测用同一组向量）：
 * - 未观测的槽位 HP 保持 `null`（UI 显示「未知」），**不用 0 冒充**；
 * - 阵亡标 `dead`，且该槽位 HP 若从未观测 ⇒ 补 0（把「阵亡」与「未知」区分开）；
 * - 非法槽位/侧别条目忽略，且不影响其他槽位；
 * - 事实里没有的回合**不生成伪帧**（丢帧是事实，回合跳号如实保留）。
 *
 * ✅ 符合 L2-004（纯函数零 IO）、L1-003（UI 只渲染）
 */
object TruthReplayFold {

    /** 单侧槽位数（双方各 6）。 */
    const val SLOT_COUNT = 6

    /** 一回合内的一条 HP 变化：`[side, slot, hp]`（side: 0=我 / 1=敌）。 */
    data class HpChange(val side: Int, val slot: Int, val hp: Int)

    /** 一条阵亡：`[side, slot]`。 */
    data class DeathChange(val side: Int, val slot: Int)

    /** 服务端一回合事实。 */
    data class TurnFact(
        val turn: Int,
        val myOnField: Int?,
        val enemyOnField: Int?,
        val hp: List<HpChange>,
        val deaths: List<DeathChange>,
    )

    /** 某个槽位在某回合的状态。 */
    data class SlotState(val name: String?, val hp: Int?, val dead: Boolean)

    /** 某一回合的双方局面。 */
    data class Frame(
        val turn: Int,
        val my: List<SlotState>,
        val enemy: List<SlotState>,
        val myOnField: Int?,
        val enemyOnField: Int?,
        val newDeathsMy: List<Int>,
        val newDeathsEnemy: List<Int>,
    )

    /**
     * 折叠事实 → 逐回合局面（按 `turns` 给定顺序；调用方传服务端已校验的升序数组）。
     *
     * @param turns 服务端 `facts.turns`
     * @param myNames 我方 6 槽名字（缺失位 null）
     * @param oppNames 敌方 6 槽名字（缺失位 null）
     */
    fun fold(
        turns: List<TurnFact>?,
        myNames: List<String?>,
        oppNames: List<String?>,
    ): List<Frame> {
        if (turns.isNullOrEmpty()) return emptyList()
        var my = initSide(myNames)
        var enemy = initSide(oppNames)
        val frames = ArrayList<Frame>(turns.size)
        for (turn in turns) {
            val myNext = my.map { it.copy() }.toMutableList()
            val enemyNext = enemy.map { it.copy() }.toMutableList()
            for (change in turn.hp) {
                val target: MutableList<SlotState> = when (change.side) {
                    0 -> myNext
                    1 -> enemyNext
                    else -> continue
                }
                if (!validSlot(change.slot)) continue
                val prev = target[change.slot]
                target[change.slot] = prev.copy(hp = change.hp, dead = prev.dead || change.hp <= 0)
            }
            val deadMy = ArrayList<Int>()
            val deadEnemy = ArrayList<Int>()
            for (death in turn.deaths) {
                val target: MutableList<SlotState> = when (death.side) {
                    0 -> myNext
                    1 -> enemyNext
                    else -> continue
                }
                if (!validSlot(death.slot)) continue
                val prev = target[death.slot]
                target[death.slot] = prev.copy(dead = true, hp = prev.hp ?: 0)
                if (death.side == 0) deadMy.add(death.slot) else deadEnemy.add(death.slot)
            }
            my = myNext
            enemy = enemyNext
            frames.add(
                Frame(
                    turn = turn.turn,
                    my = my.toList(),
                    enemy = enemy.toList(),
                    myOnField = validOnField(turn.myOnField),
                    enemyOnField = validOnField(turn.enemyOnField),
                    newDeathsMy = deadMy,
                    newDeathsEnemy = deadEnemy,
                ),
            )
        }
        return frames
    }

    private fun initSide(names: List<String?>): List<SlotState> =
        (0 until SLOT_COUNT).map { index -> SlotState(name = names.getOrNull(index), hp = null, dead = false) }

    private fun validSlot(slot: Int): Boolean = slot in 0 until SLOT_COUNT

    private fun validOnField(slot: Int?): Int? = slot?.takeIf { validSlot(it) }
}
