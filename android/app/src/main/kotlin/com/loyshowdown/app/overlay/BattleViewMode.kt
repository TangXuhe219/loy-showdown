package com.loyshowdown.app.overlay

/**
 * ADR-414 AD-3（二轮修订，2026-11-26）：**显示层模式判定状态机**。
 *
 * 取代 ADR-268「面板手动仲裁/人工锁定」思路——判据不可能 100%，但兜底 UI 默认不做，
 * 问题在机制层解决：多信号冗余 + 本局粘滞 + 单向升格（防抖动）。
 *
 * 三态语义（与 Web/Windows 批 3 同一契约，差异只在本机可得的信号源）：
 * - [VIEW_MODE_PARTICIPATE]：**正证**——本局命中 `0x3bc`（首发帧）或 `0x130b`（锁招）任一，
 *   或 Rust 身份判定（`protocol_judge_identity`，只消费不复算）给 `participate`。
 *   命中后**本局粘滞不降级**，换局（epoch 变化）/换采集会话（session 变化）复位。
 * - [VIEW_MODE_SPECTATE]：本局**零正证**且回合推进 ≥ [SPECTATE_MIN_ROUNDS]（观战流没有 `0x3bc`，
 *   这是 ADR-220 §2.4 的实测证据位）。迟到正证**单向升格**为 participate（自愈），
 *   永不反向降级（防「第 3 回合闪回观战面板」的抖动）。
 * - [VIEW_MODE_UNKNOWN]：判定未落定。**不回退功能**——面板/HUD 按全量语义渲染（推断/速度线/
 *   军师/估算照常，估算标「推断/估算」+假设），**不显示任何模式声明 /「判定中」文案**
 *   （ADR-414 AD-3 第 3 条；2026-11-28 用户修订：协议真值只在字段级权威，不作为全局门禁）。
 *
 * 为什么状态在显示层持有而不是每次纯函数重算：粘滞/单向升格都是**有记忆**的判定，
 * 必须跨 1Hz 刷新保留「本局已见过正证」这一事实；记忆以 `(session, epoch)` 为键天然复位。
 *
 * 本类**不读协议、不解析帧**：输入全部由调用方（[BattleOverlayWindow]）从既有单源取值
 * （`ProtocolCaptureProbe` 的 `sessionStartMs` / `starterSeen` / `lockInSeen` / `roundNo` /
 * `viewMode`），避免在展示层再造一套协议推断（L1-016 / L1-019）。
 *
 * ✅ 符合 L1-003（纯判定无 UI 依赖）、L1-016（判据单点，展示层只消费）、
 *    L1-019（判定未落定如实留 unknown，不猜）
 */
internal const val VIEW_MODE_PARTICIPATE = "participate"
internal const val VIEW_MODE_SPECTATE = "spectate"
internal const val VIEW_MODE_UNKNOWN = "unknown"

/**
 * 归一化显示层模式字符串：只认三态，其余（空串 / 旧值 / 拼写漂移）一律 [VIEW_MODE_UNKNOWN]。
 *
 * 为什么空串要归 unknown 而不是 participate：`OverlayState.viewMode` 空串语义是
 * 「尚未判定」（见 [OverlayState.viewMode]），把它当参战会直接跳过 AD-3 的 stable 判定。
 */
internal fun normalizeStableViewMode(raw: String): String = when (raw) {
    VIEW_MODE_PARTICIPATE, VIEW_MODE_SPECTATE -> raw
    else -> VIEW_MODE_UNKNOWN
}

/**
 * 面板 / HUD 共用的显示语义（ADR-414 AD-3 / **2026-11-28 修订**）。
 *
 * @property spectate 已落定为观战（只在这种情况下显示纯文字头行）
 * @property turnsOnly 只渲染模式无关的「回合动态」（**仅确认观战**；判定未落定不再收口）
 */
internal data class BattleDisplayMode(
    val spectate: Boolean = false,
    val turnsOnly: Boolean = false,
)

/**
 * 由 [OverlayState.viewMode] 与 [OverlayState.viewModeStabilized] 求显示语义（**纯函数**）。
 *
 * 关键分支（防倒置，2026-11-26 R-03 判据 4）：`stabilized == false` = **协议采集未运行**
 * （视觉识别路径）⇒ 稳定化判定整体不生效，面板/HUD 保持改动前的**全量语义**
 * （`turnsOnly=false`）。否则视觉模式（探针 viewMode 恒空）会被当成 unknown，
 * 整局面板退化为仅回合动态——那是砍掉了既有能力，不是观战收口。
 *
 * ★ 2026-11-28 用户口径（原话）：「协议真值的唯一性是只在某些地方，不应该成为整个系统的
 * 绊脚石」——`unknown`（判定未落定）**不再收口**：推断/速度线/军师照常展开，估算本就标
 * 「推断/估算」+假设；只有**正证观战**（[VIEW_MODE_SPECTATE]）才 turnsOnly。
 * 与 Windows `assistantBattleMirror.derivationsAllowed()` 同口径（L1-016）。
 *
 * @param viewMode [OverlayState.viewMode]（稳定化后或原始判定值）
 * @param stabilized [OverlayState.viewModeStabilized]（true = 该值由 [BattleViewModeMachine] 产出）
 */
internal fun battleDisplayMode(viewMode: String, stabilized: Boolean): BattleDisplayMode {
    if (!stabilized) return BattleDisplayMode()
    val mode = normalizeStableViewMode(viewMode)
    val spectate = mode == VIEW_MODE_SPECTATE
    return BattleDisplayMode(spectate = spectate, turnsOnly = spectate)
}

/**
 * ADR-414 AD-3（HUD 同口径，2026-11-28 修订）：是否允许渲染**推算面**（伤害 chips / 威胁 /
 * 速度线 / 军师 / 配置推断 / 技能池候选）。
 *
 * 口径 = 面板 `turnsOnly` 的镜像：**只有确认观战**才 false；参战态、判定未落定、以及
 * 「未启用稳定化」的视觉模式一律 true（非推算内容如 HP/能量/名/印记不受影响）。
 */
internal fun computedFacesAllowed(viewMode: String, stabilized: Boolean): Boolean =
    !battleDisplayMode(viewMode, stabilized).turnsOnly

/**
 * 三态模式判定器（本局粘滞 + 单向升格）。
 *
 * 线程/生命周期：由显示宿主（[BattleOverlayWindow]）单线程持有；
 * `(session, epoch)` 任一变化即整体复位。
 */
internal class BattleViewModeMachine {

    /**
     * 判定输入（每拍一个快照；全部来自既有协议事实单源，见类注释）。
     *
     * @property session 采集会话标识（`ProtocolCaptureProbe.State.sessionStartMs`，采集起点墙钟）。
     *   **变化 = 换会话复位**：VpnService 重启后 `epoch` 从 1 重计，只按 epoch 复位会把上一
     *   会话的 participate 粘滞带进新会话的观战局（R-03 抓到的真 bug）。
     * @property epoch 对局纪元（`ProtocolCaptureProbe.State.epoch`）；变化 = 换局复位
     * @property starterSeen 本局是否命中 `0x3bc` 首发帧（session `starter_usec` 非空）
     * @property lockInSeen 本局是否命中 `0x130b` 锁招帧（本局 latch，服务侧维护）
     * @property roundNo 协议回合号（**收束计数**，ADR-094；0 = 第 1 回合进行中）
     * @property judgeMode Rust `protocol_judge_identity` 的 mode（只作参与正证，不产出观战）
     */
    data class Input(
        val session: Long = 0L,
        val epoch: Long = 0L,
        val starterSeen: Boolean = false,
        val lockInSeen: Boolean = false,
        val roundNo: Int = 0,
        val judgeMode: String = "",
    )

    /** 已判定的采集会话（`null` = 尚未见过任何一拍）。 */
    private var session: Long? = null

    /** 会话内已判定的对局纪元（`null` = 尚未见过任何一拍）。 */
    private var epoch: Long? = null

    /** 本纪元已落定的模式（[VIEW_MODE_UNKNOWN] = 未落定）。 */
    private var settled: String = VIEW_MODE_UNKNOWN

    /** 当前落定模式（只读；供诊断/日志）。 */
    val mode: String
        get() = settled

    /**
     * 显式复位（采集停止 / 窗口关闭；日常换局由 [Input.epoch]、换会话由 [Input.session]
     * 变化自动复位）。
     *
     * 调用点：`BattleOverlayWindow.render` 在 `ProtocolCaptureProbe.State.running == false`
     * 的每一拍调用——视觉模式不做判定，也不保留任何跨会话记忆。
     */
    fun reset() {
        session = null
        epoch = null
        settled = VIEW_MODE_UNKNOWN
    }

    /**
     * 喂入一拍事实并返回**当前显示模式**。
     *
     * 迁移规则（顺序即优先级）：
     * 1. 采集会话变化 ⇒ 整体复位（epoch 会从 1 重计，不能只比 epoch）；
     * 2. `epoch` 变化 ⇒ 本局记忆复位（上一局的「我在打」不得延续到下一局）；
     * 3. 已落定 participate ⇒ 直接返回（**粘滞**，本局不再降级）；
     * 4. 正证命中（`0x3bc` / `0x130b` / Rust 判定 participate）⇒ participate；
     * 5. 零正证且回合推进 ≥ [SPECTATE_MIN_ROUNDS] ⇒ spectate；
     * 6. 其余保持 unknown（不对 `spectate` 设粘滞——正证迟到允许升格，反向永不发生）。
     */
    fun update(input: Input): String {
        if (session != input.session) {
            session = input.session
            epoch = input.epoch
            settled = VIEW_MODE_UNKNOWN
            return decide(input)
        }
        if (epoch != input.epoch) {
            epoch = input.epoch
            settled = VIEW_MODE_UNKNOWN
        }
        return decide(input)
    }

    /**
     * 在**已复位**的记忆上按证据推进一次（粘滞 / 正证 / 回合阈值三档）。
     *
     * 与 [update] 拆开纯粹为了让「换会话」与「换局」复用同一套判定，避免两份顺序分叉。
     */
    private fun decide(input: Input): String {
        if (settled == VIEW_MODE_PARTICIPATE) return settled
        val positive = input.starterSeen ||
            input.lockInSeen ||
            input.judgeMode == VIEW_MODE_PARTICIPATE
        if (positive) {
            settled = VIEW_MODE_PARTICIPATE
        } else if (input.roundNo >= SPECTATE_MIN_ROUNDS) {
            // 单向升格：这里只在「尚未见过正证」时写 spectate，且下一次正证会覆盖它。
            settled = VIEW_MODE_SPECTATE
        }
        return settled
    }

    companion object {
        /**
         * 观战判据的回合阈值（ADR-414 AD-3 第 2 条：回合推进 ≥2 且 `0x3bc`/`0x130b` 零命中）。
         *
         * 取 2 而不是 1：第 1 回合收束前 `0x130b` 可能仍在途（晚到批，ADR-189），
         * 阈值 1 会把参战局的前两秒闪成观战面板。
         */
        const val SPECTATE_MIN_ROUNDS = 2
    }
}
