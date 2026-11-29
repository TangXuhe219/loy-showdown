package com.loyshowdown.app.capture

/**
 * 引擎/窗口侧面板装配上下文（ADR-351 P3 Batch B · 2026-11-17）。
 *
 * ## 为什么需要它
 *
 * `PanelSnapshot` 的装配点在 [ProtocolCaptureVpnService.publish]（采集线程 1Hz 一拍），
 * 但 v2 输入里有一批事实**只存在于引擎/窗口上下文**（`FloatingBallService` 的合并态、
 * 速度线页模型、军师建议、[com.loyshowdown.app.overlay.BattleOverlayWindow] 的钉选槽）。
 * 本对象是它们到装配点的**单向转递通道**（写方各自拥有自己的数据，装配只读；
 * L1-016：语义裁决仍在 Rust `panel_truth`，这里不做任何推导）。
 *
 * ## 数据所有权（谁写谁负责）
 *
 * | 字段 | 写方 | 对应快照输入 |
 * |------|------|--------------|
 * | 引擎出战下标 / 阵亡标记 / 敌方出战名 / 伤害行 / defenderHpMax | `FloatingBallService.onMergedState` | B1 `engineActiveMy/Enemy`、`engineFainted`、B2 `enemyActiveName`、B3 `damageHpMaxRows/defenderHpMax` |
 * | 速度行 | `FloatingBallService.renderSpeedPage` | B2 `speedRows` |
 * | 军师建议 | `FloatingBallService.renderAiAdvice` | B8 `advisor` |
 * | B4 广场配置 / B4 反解信念面 | `FloatingBallService.publishEngineContextToPanelExtras` / `BattleSessionState` 协议真值收集器（1Hz，IO） | B4 `plazaConfig` / `beliefConfig`（折算在 [PanelConfigFacts]，仲裁在 Rust） |
 * | 钉选槽 | `BattleOverlayWindow`（toggleFocus / 快照回落同步 / 关局清场） | B10 `focus` |
 *
 * ## 纪律
 *
 * - **epoch 闸**：引擎侧字段（速度/伤害/军师/下标/阵亡/出战名）只在 `extras.epoch ==
 *   探针 epoch` 时参与装配（[assemblyView]），跨局残留一拍也不进快照（L1-019）；
 *   钉选槽不设闸——Rust `resolve_focus` 自带「槽不存在 ⇒ 回落」兜底。
 * - 全部 `synchronized` 访问（写方分属服务/窗口/采集三线程；1Hz 量级，锁成本可忽略）。
 * - 换局由写方自行覆盖（服务下一拍合并态即新 epoch ⇒ 旧值被闸掉；窗口关局清钉选）。
 */
internal object PanelTruthExtras {

    /** B2 速度行（`SpeedPageModel.rows` 的窄化；null = 该源没给）。 */
    data class SpeedRowIn(
        val enemyName: String,
        val obsMin: Double?,
        val obsMax: Double?,
        val theoryMin: Double?,
        val theoryMax: Double?,
    )

    /** B3② 伤害行（敌方技能/愿力冲击 → 我方 maxHp 绝对口径；min/max 为百分比）。 */
    data class DamageRowIn(
        val name: String,
        val min: Double?,
        val max: Double?,
    )

    /**
     * B4 广场配置（ADR-351 双源仲裁批 · 2026-11-17）：`EnemyConfigMatcher` 广场匹配
     * 产物经 [PanelConfigFacts] 折算后的单档完整配置。ivs 值域 = **原始档 {0,7,8,9,10}**
     * （折算层已把 0-60 内部值映射，域外 ⇒ 0 = 未解出）；0 = 该维未解出。
     */
    data class PlazaConfigIn(
        /** 协议槽号 1..=6。 */
        val slot: Int,
        /** 规范性格短名（null = 广场没给性格）。 */
        val natureName: String?,
        /** 六维原始档（hp/物攻/魔攻/物防/魔防/速；0 = 未解出）。 */
        val ivs: List<Int>,
    )

    /**
     * B4 反解信念配置面：FFI `enemy_belief_summary` 的 `configs` 经折算（±stat key 对
     * → 性格短名；公式档区间上下界 → 原始档，**某界域外 ⇒ 该维整体置 null**）。
     */
    data class BeliefConfigIn(
        /** 协议槽号 1..=6。 */
        val slot: Int,
        /** 性格候选（规范中文短名；空 = 信念无性格信息）。 */
        val natureNames: List<String>,
        /** 六维原始档区间（与 PlazaConfigIn.ivs 同序；null = 该维无信息）。 */
        val ivRanges: List<Pair<Int?, Int?>>,
    )

    /** 装配拍视图（epoch 不符 ⇒ 引擎侧字段全空，不跨局污染）。 */
    data class AssemblyView(
        val epochMatched: Boolean,
        val engineActiveMy: Int?,
        val engineActiveEnemy: Int?,
        val enemyActiveName: String?,
        val speedRows: List<SpeedRowIn>,
        val damageHpMaxRows: List<DamageRowIn>,
        val defenderHpMax: Long?,
        val advisorBestAction: String?,
        val advisorWinRate: Double?,
        /** B4 广场配置（槽号 → 折算后事实；epoch 闸放行）。 */
        val plazaBySlot: Map<Int, PlazaConfigIn>,
        /** B4 反解信念配置面（槽号 → 折算后事实；epoch 闸放行）。 */
        val beliefBySlot: Map<Int, BeliefConfigIn>,
    )

    // ── 持久态（全部经锁访问）──
    private var epoch: Long = -1L
    private var engineActiveMy: Int? = null
    private var engineActiveEnemy: Int? = null
    private var enemyActiveName: String? = null
    private var speedRows: List<SpeedRowIn> = emptyList()
    private var damageHpMaxRows: List<DamageRowIn> = emptyList()
    private var defenderHpMax: Long? = null
    private var advisorBestAction: String? = null
    private var advisorWinRate: Double? = null
    private var plazaConfigs: List<PlazaConfigIn> = emptyList()
    private var beliefConfigs: List<BeliefConfigIn> = emptyList()

    /** 槽级引擎阵亡标记（0 基下标；B1「hp 未知时回落引擎阵亡标记」的引擎半面）。 */
    private var myFainted: List<Boolean> = emptyList()
    private var enemyFainted: List<Boolean> = emptyList()

    /** 钉选槽（0 基，与窗口 holder 同基；null = 跟随场上）。 */
    private var focusMy: Int? = null
    private var focusEnemy: Int? = null

    /** 双侧同时钉选时的携带交替位（契约 `PanelInput.focus` 单焦点 ⇒ 轮流仲裁，≤2s 全覆盖）。 */
    private var focusFlip: Boolean = false

    /** 引擎上下文整拍写入（`FloatingBallService.onMergedState`，1Hz）。 */
    @Synchronized
    fun setEngineContext(
        epoch: Long,
        engineActiveMy: Int?,
        engineActiveEnemy: Int?,
        myFainted: List<Boolean>,
        enemyFainted: List<Boolean>,
        enemyActiveName: String?,
        damageHpMaxRows: List<DamageRowIn>,
        defenderHpMax: Long?,
    ) {
        this.epoch = epoch
        this.engineActiveMy = engineActiveMy
        this.engineActiveEnemy = engineActiveEnemy
        this.enemyActiveName = enemyActiveName
        this.damageHpMaxRows = damageHpMaxRows
        this.defenderHpMax = defenderHpMax
        this.myFainted = myFainted
        this.enemyFainted = enemyFainted
    }

    /** 速度行写入（`renderSpeedPage`；模型 null ⇒ 清空）。 */
    @Synchronized
    fun setSpeedRows(epoch: Long, rows: List<SpeedRowIn>?) {
        if (this.epoch != epoch) return // 旧局回灌不覆盖新局（新局首拍 setEngineContext 先行）
        this.speedRows = rows.orEmpty()
    }

    /** 军师建议写入（`renderAiAdvice`；null = 无建议 ⇒ 输入不带 advisor）。 */
    @Synchronized
    fun setAdvisor(epoch: Long, bestAction: String?, winRate: Double?) {
        if (this.epoch != epoch) return
        this.advisorBestAction = bestAction
        this.advisorWinRate = winRate
    }

    /**
     * B4 广场配置写入（`FloatingBallService.publishEngineContextToPanelExtras`；
     * 折算见 [PanelConfigFacts.plazaRowsFrom]，本对象不推导）。
     */
    @Synchronized
    fun setPlazaConfigs(epoch: Long, rows: List<PlazaConfigIn>?) {
        if (this.epoch != epoch) return // 与 setSpeedRows 同闸：新局首拍 setEngineContext 先行
        this.plazaConfigs = rows.orEmpty()
    }

    /**
     * B4 反解信念配置面写入（`BattleSessionState` 协议真值收集器 1Hz 拉取；
     * 折算见 [PanelConfigFacts.beliefFrom]）。
     */
    @Synchronized
    fun setBeliefConfigs(epoch: Long, rows: List<BeliefConfigIn>?) {
        if (this.epoch != epoch) return
        this.beliefConfigs = rows.orEmpty()
    }

    /** 钉选槽写入（窗口侧；0 基；双侧 null = 跟随场上）。 */
    @Synchronized
    fun setFocus(my: Int?, enemy: Int?) {
        focusMy = my
        focusEnemy = enemy
    }

    /** 装配拍视图（引擎侧字段按 epoch 闸放行）。 */
    @Synchronized
    fun assemblyView(probeEpoch: Long): AssemblyView = if (epoch == probeEpoch) {
        AssemblyView(
            epochMatched = true,
            engineActiveMy = engineActiveMy,
            engineActiveEnemy = engineActiveEnemy,
            enemyActiveName = enemyActiveName,
            speedRows = speedRows,
            damageHpMaxRows = damageHpMaxRows,
            defenderHpMax = defenderHpMax,
            advisorBestAction = advisorBestAction,
            advisorWinRate = advisorWinRate,
            plazaBySlot = plazaConfigs.associateBy { it.slot },
            beliefBySlot = beliefConfigs.associateBy { it.slot },
        )
    } else {
        AssemblyView(
            epochMatched = false,
            engineActiveMy = null,
            engineActiveEnemy = null,
            enemyActiveName = null,
            speedRows = emptyList(),
            damageHpMaxRows = emptyList(),
            defenderHpMax = null,
            advisorBestAction = null,
            advisorWinRate = null,
            plazaBySlot = emptyMap(),
            beliefBySlot = emptyMap(),
        )
    }

    /** 槽级引擎阵亡标记（0 基下标；越界 = null）。 */
    @Synchronized
    fun fainted(side: String, index: Int): Boolean? =
        (if (side == "my") myFainted else enemyFainted).getOrNull(index)

    /**
     * B10 焦点携带裁决：契约 `PanelInput.focus` 单焦点——敌方钉选优先（ADR-132 谱系）；
     * 双侧同时钉选时按 [focusFlip] 轮流携带（每侧 ≤2s 得到一次 Rust 回落仲裁）。
     *
     * @return `(side, slot 1..6)`；null = 无钉选（跟随场上）。
     */
    @Synchronized
    fun carryFocus(): Pair<String, Int>? {
        val my = focusMy?.takeIf { it in 0..5 }
        val enemy = focusEnemy?.takeIf { it in 0..5 }
        return when {
            my == null && enemy == null -> null
            my != null && enemy != null -> {
                focusFlip = !focusFlip
                if (focusFlip) "enemy" to (enemy + 1) else "my" to (my + 1)
            }
            enemy != null -> "enemy" to (enemy + 1)
            else -> "my" to (my!! + 1)
        }
    }

    /** 全清（进程内测试/极端复位用；常规流转靠 epoch 闸 + 写方覆盖）。 */
    @Synchronized
    fun reset() {
        epoch = -1L
        engineActiveMy = null
        engineActiveEnemy = null
        enemyActiveName = null
        speedRows = emptyList()
        damageHpMaxRows = emptyList()
        defenderHpMax = null
        advisorBestAction = null
        advisorWinRate = null
        plazaConfigs = emptyList()
        beliefConfigs = emptyList()
        myFainted = emptyList()
        enemyFainted = emptyList()
        focusMy = null
        focusEnemy = null
        focusFlip = false
    }
}
