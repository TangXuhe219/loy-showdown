package com.loyshowdown.app.capture

import android.util.Log
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow

/**
 * 协议会话显示阶段（ADR-183 批1）。
 *
 * 实际实现效果：**面板/浮窗可见性的唯一门控**（对齐 Windows `idle/starter/battle` phase，
 * F-55）——视觉识别帧不再是可见性的驱动源，只是数据输入之一。
 *
 * | 阶段 | 进入条件（全部为协议事实 + 用户动作） | 允许的显示 |
 * |---|---|---|
 * | [IDLE] | 探针刚启动 / 结算收场后 / 本局尚无首发帧 | 无（点球只登记意图，不开面板） |
 * | [STARTER] | 本局首个 `0x3bc`（Rust 侧纪元推进） | 首发面板（**点球**或**ADR-214 自动开局**才开；数据本身不自动开） |
 * | [BATTLE] | 本局首个 `0x131a`/`0x1324` **且** 已入场 **且** 首发面板不在屏 | 战斗浮窗 |
 * | [SETTLE] | 本局 `0x132c` 含结算块（唯一结束源，F-55/F-84） | 无（hide 通道收场） |
 *
 * 三条不变量（用户 2026-10-23 口径固化）：
 * 1. **数据到达不得自行开视图**：阶段迁移只看事实，开视图必须另有入场动作
 *    （[onUserEntered] 由点球**或 ADR-214 自动开局**触发）；`STARTER` 只代表「可以开」，
 *    不代表「已经开」。ADR-214 的边界修订：**协议帧**仍不得开视图，「用户已进入首发界面」
 *    （自动开局的触发前提）属用户意图信号，可开。
 * 2. **结算 = 记录不呈现**：`SETTLE` 一到立即收场，结算名单（12 头像形态真值）只进
 *    Rust 记录队列（`protocol_settle_roster_json`），任何面板不得因它重开。
 * 3. **纪元作废**：纪元推进（新局边界）后，上一纪元的在飞载荷全部作废；`enteredByUser`
 *    例外——跨边界保留（Windows「点球早于 0x3bc」续开语义：用户点球常早于确认帧）。
 */
enum class ProtocolSessionState {
    /** 无对局 / 已收场：任何面板都不得显示。 */
    IDLE,

    /** 首发阶段：`0x3bc` 已到（双方 12 只可得），等待用户点球。 */
    STARTER,

    /** 对局阶段：战斗帧已到且用户已入场。 */
    BATTLE,

    /** 结算：`0x132c` 结算块已到，必须走 hide 通道收场。 */
    SETTLE,
}

/**
 * 协议会话阶段机（单例；进程内唯一状态源）。
 *
 * 线程模型：只在 [ProtocolCaptureProbe] 的轮询协程（IO）与界面（Main）两侧读写，
 * 内部用 [MutableStateFlow] 原子换值，调用方无需加锁。
 */
object ProtocolSessionPhase {

    private const val TAG = "LoyProtocolPhase"

    /**
     * 阶段快照。
     *
     * @property phase 当前阶段
     * @property epoch 对局纪元（0 = 尚无对局；每个新局边界 +1，来自 Rust 侧同值）
     * @property starterUsec 本局首个 `0x3bc` 墙钟（微秒；0 = 未收到）
     * @property battleUsec 本局首个战斗帧墙钟（微秒；0 = 未开始）
     * @property settleUsec 本局结算帧墙钟（微秒；0 = 未结算）
     * @property userEntered 用户是否已点球入场（每局唯一会话入口；跨纪元保留，结算清零）
     * @property panelOnScreen 首发面板是否在屏（会话内有效）
     */
    data class Snapshot(
        val phase: ProtocolSessionState = ProtocolSessionState.IDLE,
        val epoch: Long = 0L,
        val starterUsec: Long = 0L,
        val battleUsec: Long = 0L,
        val settleUsec: Long = 0L,
        val userEntered: Boolean = false,
        val panelOnScreen: Boolean = false,
    )

    private val _state = MutableStateFlow(Snapshot())
    val state: StateFlow<Snapshot> = _state.asStateFlow()

    /**
     * 喂入协议事实（[ProtocolCaptureProbe] 轮询每拍调用一次，幂等）。
     *
     * 迁移规则（顺序敏感，先结算后战斗）：
     * 1. 纪元变化 ⇒ 本局事实重置（阶段由 `starterUsec` 决定 STARTER / IDLE）；
     * 2. `settleUsec` 非空 ⇒ [ProtocolSessionState.SETTLE]（最高优先级，且**本纪元内不退出**：
     *    下一次迁移只可能是下一局的纪元推进——这样多个订阅方各自幂等收场，不存在
     *    「一个订阅方把状态推进走、另一个订阅方永远看不到 SETTLE」的竞态）；
     *    进入 SETTLE 时清 `userEntered`——下一局必须重新点球（点球=每局唯一会话入口）；
     * 3. `battleUsec` 非空 + 已入场 + 面板不在屏 + 本局未结算 ⇒ [ProtocolSessionState.BATTLE]。
     *
     * **不做**的事：不因数据到达而开视图、不隐藏任何窗口（收场动作由订阅方在收到 SETTLE
     * 后自行幂等执行，本对象只管状态）。
     */
    fun onProtocolFacts(
        epoch: Long,
        starterUsec: Long?,
        battleUsec: Long?,
        settleUsec: Long?,
    ) {
        val current = _state.value
        var next = if (epoch != current.epoch) {
            // 纪元推进（或探针重启归零）：上一纪元事实整体作废。
            // enteredByUser / panelOnScreen 保留——用户点球常早于确认帧（0x3bc 成簇出现，
            // 确认时刻的那一帧仍会推进纪元），清掉会让本局再也进不了 BATTLE。
            current.copy(
                epoch = epoch,
                starterUsec = starterUsec ?: 0L,
                battleUsec = battleUsec ?: 0L,
                settleUsec = settleUsec ?: 0L,
                phase = if (starterUsec != null) {
                    ProtocolSessionState.STARTER
                } else {
                    ProtocolSessionState.IDLE
                },
            )
        } else {
            current
        }
        // 同纪元内事实只增不减（Rust 侧已是「首个帧钟」语义，这里的 or 只为容忍空值）
        next = next.copy(
            starterUsec = starterUsec ?: next.starterUsec,
            battleUsec = battleUsec ?: next.battleUsec,
            settleUsec = settleUsec ?: next.settleUsec,
        )
        next = when {
            next.settleUsec > 0L -> {
                if (next.phase == ProtocolSessionState.SETTLE) {
                    next
                } else {
                    next.copy(
                        phase = ProtocolSessionState.SETTLE,
                        userEntered = false,
                        panelOnScreen = false,
                    )
                }
            }
            next.battleUsec > 0L &&
                next.userEntered &&
                !next.panelOnScreen &&
                (next.phase == ProtocolSessionState.STARTER ||
                    next.phase == ProtocolSessionState.IDLE) -> {
                next.copy(phase = ProtocolSessionState.BATTLE)
            }
            else -> next
        }
        apply(next)
    }

    /**
     * 入场登记（**唯一实现**；点球与 ADR-214 自动开局共用）。
     *
     * 实际实现效果：登记 `userEntered` 并尝试迁移到 [ProtocolSessionState.BATTLE]
     * ——若战斗帧已到（入场晚于对局开始），即刻进对局态；否则留在 STARTER 等面板。
     *
     * 受理性：**拒收 SETTLE**（结算后不建会话）；**IDLE 受理**——探针中途启动时本局
     * 没有 `0x3bc`（只在对局开始时发送），但 `0x131a/0x1324` 已经在流里，用户此时点球
     * 必须能开战斗浮窗（Windows「中盘启动无该帧」同口径，F-84）。开首发面板仍要求
     * STARTER（`maybeShowProtocolPanel` 门控），故 IDLE 入场只会进对局态、不会误弹首发面板。
     *
     * ADR-214（2026-10-29）：`reason` 只影响日志文案——**自动开局与点球走同一状态写入口**，
     * 区别只在「谁触发」，不新增第二条入场逻辑（L1-016）。
     *
     * @param reason 触发来源（`点球` / `自动开局`）；仅日志用。
     * @return 本拍是否因此迁移到 BATTLE（调用方据此决定「开首发面板」还是「进对局」）
     */
    fun onUserEntered(reason: String = "点球"): Boolean {
        val current = _state.value
        if (current.phase == ProtocolSessionState.SETTLE) {
            Log.i(TAG, "${reason}入场被拒（phase=SETTLE）——结算后不建会话")
            return false
        }
        if (current.userEntered) return current.phase == ProtocolSessionState.BATTLE
        val next = current.copy(userEntered = true)
        _state.value = next
        Log.i(TAG, "${reason}入场（epoch=${next.epoch} phase=${next.phase}）")
        onProtocolFacts(next.epoch, null, null, null)
        return _state.value.phase == ProtocolSessionState.BATTLE
    }

    /** 首发面板显隐登记（`starter → battle` 迁移要求面板不在屏）。 */
    fun onPanelVisibility(visible: Boolean) {
        val current = _state.value
        if (current.panelOnScreen == visible) return
        _state.value = current.copy(panelOnScreen = visible)
        if (!visible) {
            // 面板收起后重算一次：战斗帧早到而面板占着屏时，收起即进对局态。
            onProtocolFacts(current.epoch, null, null, null)
        }
    }

    /** 已做过「动作行取证」的纪元（每局一次；-1 = 未做）。 */
    private var evidenceEpoch: Long = -1L

    /** 结算取证闸：同纪元只放行一次（调用方据此 dump 原始动作行）。 */
    fun stepSettleOnce(epoch: Long): Boolean {
        if (!_state.value.let { it.settleUsec > 0L } && _state.value.phase != ProtocolSessionState.SETTLE) {
            return false
        }
        if (evidenceEpoch == epoch) return false
        evidenceEpoch = epoch
        return true
    }

    /** 探针停止 / 用户关闭助手：全量复位（含纪元）。 */
    fun reset() {
        _state.value = Snapshot()
        Log.i(TAG, "阶段机复位（探针停止）")
    }

    /**
     * 用户**主动结束对局**（点球 → 结束确认）。
     *
     * 为什么必须清 `userEntered`：显示闸 = `phase==BATTLE && userEntered`；手动结束若只清
     * Activity 侧标记，协议拍仍会以 `userEntered=true` 反复补推战斗卡 ⇒ **关掉又拉起、
     * 无限循环**（2026-10-23 实机）。这里同时把相位落回 IDLE（本局协议可能压根没收到结算帧，
     * 不能等 SETTLE），下一局由 0x3bc 纪元推进重新进 STARTER。
     */
    fun endByUser() {
        val current = _state.value
        if (!current.userEntered && current.phase == ProtocolSessionState.IDLE) return
        _state.value = current.copy(
            phase = ProtocolSessionState.IDLE,
            userEntered = false,
            panelOnScreen = false,
        )
        Log.i(TAG, "用户手动结束对局 ⇒ IDLE（epoch=${current.epoch}；清入场标记，停止自动补推）")
    }

    /** 当前阶段（便捷读）。 */
    fun phase(): ProtocolSessionState = _state.value.phase

    private fun apply(next: Snapshot) {
        val current = _state.value
        if (next == current) return
        _state.value = next
        if (next.phase != current.phase) {
            Log.i(
                TAG,
                "phase ${current.phase} → ${next.phase} " +
                    "(epoch=${next.epoch} starter=${next.starterUsec} " +
                    "battle=${next.battleUsec} settle=${next.settleUsec} " +
                    "userEntered=${next.userEntered} panel=${next.panelOnScreen})",
            )
        }
    }
}
