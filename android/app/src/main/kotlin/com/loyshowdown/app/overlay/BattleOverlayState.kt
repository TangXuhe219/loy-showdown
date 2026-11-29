package com.loyshowdown.app.overlay

/**
 * 战斗浮窗实时快照（类型化，2026-08-23 架构一致性重做）。
 *
 * 取代「MainActivity → Service → Window」之间的 JSON 字符串传递：同进程内
 * 无谓序列化/反序列化既降低类型安全，又让跨层契约散落在字符串里。改为强类型
 * 数据类后，由 [com.loyshowdown.app.MainActivity] 从 ViewModel 映射构建，
 * 经 [FloatingBallService.showBattleOverlay] 透传给 [BattleOverlayWindow.render]。
 *
 * 字段语义与旧 JSON 键逐项对齐（scene/phase/tier/confidence/myPlayerName/
 * enemyPlayerName/my[]/enemy[]），供 Compose 面板 [BattleOverlayPanel] 直接消费。
 *
 * 数据源 = [com.loyshowdown.app.viewmodel.LineupRecognitionViewModel.RecognitionResult]
 * + [com.loyshowdown.app.service.FloatingBattleSession]（阶段名 + 双方玩家名）。
 *
 * 2026-08-26 扩展：新增引擎状态字段（turn/weather/winner/pendingSwitch 等），
 * 供 [FloatingBattleEngineManager] 解析 Rust 引擎返回的完整状态快照。
 *
 * ✅ 符合 L1-003（纯数据模型无副作用）、L2-015（Kotlin 编码）
 */
data class OverlayState(
    /** 识别场景（starter_select / battle_4skills / battle_7skills / battle_result / unknown）。 */
    val scene: String,
    /** 对局阶段（`FloatingBattleSession.Phase` 枚举名：IDLE/STARTER_SELECT/BATTLE/RESULT/ENDED）。 */
    val phase: String,
    /** 段位（§4.2）：master_below / master_above / unknown。 */
    val tier: String,
    /** 识别置信度（0~1）。 */
    val confidence: Double,
    /** 我方玩家名（首发界面识别，可为空）。 */
    val myPlayerName: String = "",
    /** 敌方玩家名（首发界面识别，可为空）。 */
    val enemyPlayerName: String = "",
    /** 我方队伍精灵。 */
    val my: List<OverlayPet> = emptyList(),
    /** 敌方队伍精灵。 */
    val enemy: List<OverlayPet> = emptyList(),
    /** 战斗横幅事件流（§4.3，已转可读文本，供面板展示）。 */
    val events: List<String> = emptyList(),
    // ── 引擎扩展字段（2026-08-26 · 战斗引擎接入） ──
    /** 当前回合数。 */
    val turn: Int = 0,
    /** 对局是否已结束。 */
    val finished: Boolean = false,
    /** 胜者索引（0=我方，1=敌方，null=未决）。 */
    val winner: Int? = null,
    /** 天气状态（如 "sunny" / "rain" / ""）。 */
    val weather: String = "",
    /** 天气剩余回合数。 */
    val weatherTurns: Int = 0,
    /** 我方存活精灵数。 */
    val myLives: Int = 6,
    /** 敌方存活精灵数。 */
    val enemyLives: Int = 6,
    /** 我方当前出战精灵索引。 */
    val myCurrentIdx: Int = 0,
    /** 敌方当前出战精灵索引。 */
    val enemyCurrentIdx: Int = 0,
    /**
     * 协议确证的出场槽（1..6；null = **未判定**，ADR-258）。
     *
     * 来源 = Rust `PanelSnapshot.my/enemy.activeSlot`。与 [myCurrentIdx]/[enemyCurrentIdx]
     * 的区别是语义：`CurrentIdx` 是「引擎/识别认为的当前位」，本字段是**协议证据确证**。
     * 未判定时展示层必须显示「出战未判定」，**禁止**拿 CurrentIdx 顶替
     * （ADR-258 原始错因：把首发位当场上）。
     */
    val protocolActiveMy: Int? = null,
    val protocolActiveEnemy: Int? = null,
    /** 待换人信息（null = 无需换人）。 */
    val pendingSwitch: PendingSwitchInfo? = null,
    // ── 谁先手（2026-08-26 · 战斗数据闭环） ──
    /** 我方是否先手（true = 我方先手，false = 敌方先手；null = 未确定）。 */
    val myWentFirst: Boolean? = null,
    // ── 敌方数据匹配（2026-08-26 · 阵容广场配置聚合） ──
    /** 敌方「可能配置」展示（与 [enemy] 列表索引对齐；无匹配项缺省）。 */
    val enemyPossibleConfigs: List<EnemyPossibleConfig> = emptyList(),
    // ── 敌方技能区（2026-09-03 · 横幅实测 + 威胁预览） ──
    /** 敌方当前出战精灵的横幅实测技能（时序去重；技能区置顶 + 「实战」标记）。 */
    val enemyObservedSkills: List<String> = emptyList(),
    // ── 数据降级（2026-09-04 · P0-1 诚实呈现） ──
    /**
     * 本局是否已降级（引擎与实况错位，停伤害预推/军师建议）。
     *
     * 降级后 UI 仍渲染快照与横幅记录（保真呈现已发生的事件），但不再预推伤害/军师
     * （防误导）；标题条显示「本局数据降级」角标。
     */
    val degraded: Boolean = false,
    /**
     * 技能面未落地（ADR-253，2026-11-02 · 报障 #53 复盘）。
     *
     * 协议 4 技已拿到、但引擎当前技能面仍是图鉴/带入面 ⇒ 军师此刻算的是「没带的技」，
     * 本态**停发建议**并显式标注理由。与 [degraded]（错位降级，整局不可恢复）分列：
     * 本态可自愈（引擎面落地即清），不得并入永久降级。
     */
    val adviceSkillFaceStale: Boolean = false,
    /**
     * ADR-244 D2/D5（B26）：**阵亡补位窗口**——「换谁上」的候选与估值。
     *
     * 双源互证（用户 2026-10-31 裁定）：引擎 `pending_switch` ∪ 协议阵亡；
     * `active=false`/`null` ⇒ 不显示补位面板（常规军师照常）。
     */
    val forcedSwitch: ForcedSwitchUi? = null,
    // ── 引擎就绪态（2026-09-10 · D5：引擎为唯一数据源，未就绪显式提示） ──
    /**
     * 引擎是否已就绪（本状态是否来自 Rust 引擎会话）。
     *
     * true = 由 [FloatingBattleEngineManager] 解析引擎状态产出（含技能/伤害预览）；
     * false = 引擎未激活/开局失败——面板须显示「引擎未就绪 + [startError]」，
     * **不得**降级为裸 OCR 内容（D5：移除裸 OCR 降级路径）。
     */
    val ready: Boolean = true,
    /** 引擎未就绪原因（来自 [FloatingBattleEngineManager.lastStartError]；就绪时为 null）。 */
    val startError: String? = null,
    // ── 协议真值（ADR-181 P1 · 0x1316 名单 + 0x131a 回合） ──
    /**
     * 协议回合号 = **收束计数**（ADR-094 `round_assembly` 决策单源）。
     *
     * 0 = 第 1 回合进行中（尚未收束），每收束一次 +1。**不是** 0x131a 的 hint（那是
     * 动作序号；ADR-094 永久禁止映射成回合号——旧实现据此显示，实机出现 0/2/3/6 跳号）。
     */
    val protocolTurn: Int = 0,
    /** 协议回合号是否可用（true 时标题条显示 `回合 protocolTurn`，含回合 0）。 */
    val protocolRoundKnown: Boolean = false,
    /** 协议名单（0x1316 原样名，空格分隔；空串 = 未到）。 */
    val protocolMyLineup: String = "",
    val protocolEnemyLineup: String = "",
    /**
     * 本局阵容代入标签（`<队名>（自动匹配 / 已保存出战队伍）`；空串 = 未代入）。
     *
     * 用户口径（2026-10-24）：「现在的 UI 根本就没有阵容代入相关的」——面板必须明示
     * 本局我方配置从哪来、有没有代入，避免把「图鉴前 4 技」当成真配置。
     */
    val protocolMyTeamName: String = "",
    /** 本回合**合法动作全集**（引擎 `legal_actions` 直出；军师下方分组展示，供人工校对）。 */
    val legalActions: List<LegalActionUi> = emptyList(),
    /** 协议动作行（0x130b/0x1322，已格式化；最近 12 条）。 */
    val protocolActions: List<String> = emptyList(),
    /**
     * 按回合分组的回合动态（ADR-187 G3）：已收束回合（[RoundUi.current]=false）+ 本回合
     * （true）。回合号由 Rust 收束事件冻结，不再由行插入时猜测。
     */
    val protocolRounds: List<com.loyshowdown.app.capture.ProtocolCaptureProbe.RoundUi> = emptyList(),
    /**
     * 受击威胁表（逐技「几回合打死我」）——**由 Rust `threat_ko_rows_json` 单点产出**
     * （2026-11-08 A 面板对齐批）。
     *
     * Windows A 版「血能与场面」区有这个表（`threatTable`），Android 长期缺失；
     * 现在两端共用同一实现（`boundary-common::panel_content::threat_ko_rows`），
     * Kotlin 只解析与渲染，**禁止本地排序/截断/换算单位**（L1-016）。
     */
    val threatRows: List<ThreatRowUi> = emptyList(),
    /**
     * 面板数据缺口（P2.3，机读码，来自 Rust `PanelSnapshot.gaps`）。
     *
     * 语义 = 「这些字段**没有证据**，面板会显示『未知·原因』」。展示层只准把它翻成
     * 用户可读原因（[com.loyshowdown.app.overlay.panelGapLabel]），
     * **禁止据此自行补值**（L1-019 / 契约 §1）。
     */
    val panelGaps: List<String> = emptyList(),
    /**
     * 面板真值快照原文（`panel_snapshot/v2` JSON；ADR-351 P3）。
     *
     * 由采集拍装配（`PanelTruthAdapter` → Rust `panel_snapshot_json`），窗口合并链透传；
     * C 档 HUD 与面板的 v2 字段（displayCurrent/focus/hpLine/speedLine/rounds/…）统一
     * 经 [com.loyshowdown.app.overlay.PanelSnapshotCodes] 解析消费，**禁止**在消费端
     * 再现本地语义推导（L1-016）。空串 = 快照缺席 ⇒ 渲染按缺证回退 `—`/`?`（D5-③）。
     */
    val panelSnapshotJson: String = "",
    /**
     * 每槽技能面来源（`PanelSnapshot.skillsKind`；槽 1..6）。
     *
     * 只用于展示「推测面/技能池/引擎面」标注，**不得**据此改技能顺序或补值（L1-019）。
     */
    val mySkillsKind: Map<Int, String> = emptyMap(),
    val enemySkillsKind: Map<Int, String> = emptyMap(),
    // ── 采集健康（2026-10-25：旧实现只在设置页可见，浮窗永远显示不出「为什么没数据」） ──
    /** 采集停滞（TUN 计数 ≥30s 不增）。 */
    val captureStalled: Boolean = false,
    /**
     * ADR-288 §八 / B44：PVE 野怪卡快照 JSON（`{"current":[...],"previous":[...]}`）。
     *
     * 空串 = 尚未采到；两数组都空 = 本局无野怪（PVP）。**渲染在 L4**，本层只透传事实，
     * 禁止在这里解析/补值（L1-019）。
     */
    val wildJson: String = "",
    /**
     * 本局内发生过网络切换（Wi-Fi ↔ 移动数据）。
     *
     * 与 [captureStalled] 的区别：后者是 30s 后才会亮的**现象**，本字段给**原因**。
     * 切网后游戏长连接已重建，本局协议流通常不可恢复 ⇒ 文案必须直接给正确动作
     * （结束本局→完全关闭游戏→重开），而不是让用户反复关开识别服务。
     */
    val networkChanged: Boolean = false,
    /** 疑似游戏连接早于探针（本局 VpnService 接管不到）。 */
    val connectionsPredateProbe: Boolean = false,
    /** 探针运行 ≥90s 但累计包数仍为 0（游戏未开 / 流量未进 VPN）。 */
    val noTraffic: Boolean = false,
    /** 协议静默：对局阶段 TUN 有流量但 ≥30s 无新协议动作/回合。 */
    val protocolSilent: Boolean = false,
    val protocolSilentSeconds: Int = 0,
    /**
     * **ADR-306 W1：通道健康三态**（`idle` / `healthy` / `degraded` / `dead`；空 = 未知）。
     *
     * 判定在 Rust 单点（`protocol_wire::capture_health`，与 Windows 同一份）；面板据此
     * 显示「哪条链路断了」。`dead` 下不得让面板看起来一切正常（L1-019）。
     */
    val channelHealthState: String = "",
    /** 原因码：`capture_zero` / `protocol_drift` / `battle_lag`（空 = 无异常）。 */
    val channelHealthReason: String = "",
    /** `battle_lag` 的停滞秒数（非该原因 = 0）。 */
    val channelHealthLagSeconds: Long = 0L,
    /** 采集错误（VPN 撤销 / 轮询异常 / 启动失败 / 采集线程退出）。 */
    val captureError: String? = null,
    /** 对局纪元（人工修正的跨局防护；来自 Rust 采集器）。 */
    val protocolEpoch: Long = 0L,
    /**
     * ADR-225 AD-1 / ADR-221 D3（2026-10-30 · 欠账 B18）：本局身份判定模式。
     *
     * `participate` / `spectate` / `unknown`（空串 = 尚未判定，等价 unknown）。
     * 来源 = `ProtocolCaptureProbe.State.viewMode`（Rust `protocol_judge_identity` 判定）。
     *
     * ADR-414 AD-3（2026-11-26 · 二轮修订）：**面板消费的是稳定化后的值**——
     * [BattleOverlayWindow.render] 用 [BattleViewModeMachine]（`0x3bc`/`0x130b` 正证粘滞 +
     * 「回合推进 ≥2 且零正证 ⇒ spectate」+ 单向升格）覆写本字段后再下发，故面板看到的
     * `unknown` = 判定未落定（此时只渲染模式无关的「回合动态」，不声明任何模式）。
     *
     * 显示层用途：**观战局禁止出现「我方/敌方」**（上传者未参战，无「我」可言）——
     * 面板按本字段选词（左方/右方），见 `BattleOverlayPanel` 的 `localizedSideLabels`。
     * `unknown` 期保持既有措辞（不主动改词，避免二义局文案抖动）。
     */
    val viewMode: String = "",
    /**
     * ADR-414 AD-3（2026-11-26 R-03 判据 4）：[viewMode] 是否为**稳定化判定产物**。
     *
     * true = 协议采集运行中，[viewMode] 由 [BattleViewModeMachine]（`0x3bc`/`0x130b` 正证粘滞 +
     * 回合阈值 + 单向升格）产出 ⇒ 面板/HUD 的观战收口（只留回合动态、停推算面）生效。
     * false = **协议采集未运行**（视觉识别路径）：探针 viewMode 恒空，此时**不得**按 unknown
     * 收口——面板/HUD 保持改动前的全量语义（见 [battleDisplayMode]）。
     */
    val viewModeStabilized: Boolean = false,
) {
    companion object {
        /** 空快照：窗口初始/无内容时兜底。 */
        val Empty = OverlayState(
            scene = "unknown",
            phase = "IDLE",
            tier = "",
            confidence = 0.0,
        )
    }
}

/**
 * 单只精灵的对局快照数据。
 *
 * 映射自 [com.loyshowdown.app.viewmodel.LineupRecognitionViewModel.RecognizedPet]。
 * 2026-08-26 扩展：新增引擎运行时字段（HP 绝对值/能量/技能/状态效果等）。
 */
data class OverlayPet(
    /** 精灵名（图鉴名，可能为空串）。 */
    val name: String = "",
    /** 显示名（自定义昵称/横幅名，优先展示；为空时回退 [name]）。 */
    val displayName: String? = null,
    /** 形态业务键 form_uid 字符串（空串 = 未知；2026-09-07 由 Int 改 String，对齐 form_uid 语义）。 */
    val formId: String = "",
    /** 剩余血量百分比（-1 或 null = 未识别）。 */
    val hpPercent: Double? = null,
    // ── 引擎扩展字段（2026-08-26 · 战斗引擎接入） ──
    /** 当前 HP（绝对值）。 */
    val hp: Int = 0,
    /** 最大 HP。 */
    val maxHp: Int = 0,
    /** 当前能量（引擎快照同步；0 = 未知/未同步）。 */
    val energy: Int = 0,
    /** 能量上限（引擎快照同步；0 = 未知/未同步，引擎按特性初始化）。 */
    val energyCap: Int = 0,
    /** 是否已倒下。 */
    val fainted: Boolean = false,
    /** 等级（速度线/对局信息展示；0 = 未识别）。 */
    val level: Int = 0,
    /** 速度（六维·速；供双方 12 只精灵速度线对比）。 */
    val speed: Int = 0,
    /** 属性列表（如 ["fire"] / ["water", "ice"]）。 */
    val types: List<String> = emptyList(),
    /** 特性名。 */
    val traitName: String = "",
    /**
     * 性格名（引擎 `nature_name`：我方 = 带入队伍配置，敌方 = 当前假设/推断值）。
     *
     * ADR-206 B4：速度线/推断页二级窗展示「性格」段用；空串 = 未带入/未知（不编）。
     */
    val natureName: String = "",
    /** 引擎返回的技能列表（含 power/type/cost 等完整参数）。 */
    val skills: List<OverlaySkill> = emptyList(),
    /** 状态效果（中毒/烧伤/冰冻等）。 */
    val statusEffects: List<OverlayStatusEffect> = emptyList(),
    /** 能力增益/减益（攻击+1 / 速度-2 等）。 */
    val statBuffs: List<OverlayStatBuff> = emptyList(),
    /**
     * 占位槽标记（首发面板预留的随机/空槽，2026-09-10 对局补槽）。
     *
     * 引擎以 `is_placeholder` 下发：该槽仅用于槽位序号对齐，不参与任何战斗计算；
     * UI 据此显示「随机」而非占位名（[name] 为占位名）。
     * 对局中识别到真实精灵后经 FFI 原位补槽 → 该槽置 false 恢复正常参战。
     */
    val isPlaceholder: Boolean = false,
    /** 协议真实携带技能（`0x131a` 技能池；空 = 未到，UI 不显示该行）。 */
    val protocolSkills: List<String> = emptyList(),
    /** 愿力冲击行（ADR-313；null = 本回合无该技/未知，不渲染）。 */
    val wishStrike: OverlayWishStrike? = null,
) {
    /**
     * 展示名（2026-10-22 修正）：**displayName（协议昵称）优先，空时回退 name（图鉴名）**。
     *
     * 历史与边界：2026-09-04 曾拍板「视觉昵称不上浮窗、只用于匹配」——该口径针对**视觉/横幅**
     * 昵称；2026-10-22 起 displayName 改由**协议 `0x1316` 名单**写入（真值）并在此优先展示
     * （用户实机：协议读到「青霜」，面板却被视觉物种名顶掉）；视觉昵称仍不写入该字段。
     * 旧实现 `name.ifBlank { displayName }` 与注释相反，是「视觉压过协议」的根因（CORR-UI-009）。
     */
    val label: String
        get() = displayName?.takeIf { it.isNotBlank() } ?: name

    /**
     * 展示用名称：占位槽（首发面板随机/空槽）统一显示「随机」，其余取 [label]
     * （2026-09-10 对局补槽）。
     *
     * 与 [label] 的区别：占位槽的 [name] 仅是为满足 `SnapPet.name` 必填契约下发的
     * 占位名（并非真实精灵），UI 一律以「随机」呈现（对齐首发面板
     * `LineupSelectionPanel` 对 isRandom 槽的「随机」口径），避免占位名外泄给用户。
     * 对局中识别到真实精灵原位补槽后 [isPlaceholder] 置 false，自动回到真实精灵名。
     */
    val displayLabel: String
        get() = if (isPlaceholder) "随机" else label
}

/**
 * 受击威胁表的一行（Rust `threat_ko_rows` 产物，字段一一对应）。
 *
 * `koTurns == null` = HP 未知或伤害为 0（**不知道**，不是 0 回合）；UI 显示「—」。
 */
data class ThreatRowUi(
    val name: String,
    val damage: Int,
    val min: Int,
    val max: Int,
    val hpPctMin: Double,
    val hpPctMax: Double,
    val koTurns: Int?,
)

/** 浮窗技能数据（引擎返回的完整技能参数）。 */
data class OverlaySkill(
    val name: String = "",
    val power: Int = 0,
    val type: String = "",
    val category: String = "",
    val energyCost: Int = 0,
    /** 明暗分支选择技能（对齐 Rust is_choice_skill；供 UI 特殊标注）。 */
    val isChoiceSkill: Boolean = false,
    /** 预计伤害：我方当前出战精灵用该技能打敌方当前场上精灵的真实伤害（Rust 全量引擎）。 */
    val damage: Int = 0,
    /** 预计伤害占敌方当前场上精灵最大 HP 百分比（0~100，一位小数，展示用）。 */
    val hpPercent: Double? = null,
    // ── 伤害范围（2026-09-03 · 敌方配置不确定性） ──
    /** 伤害百分比下界（敌方个体值极端配置下的最小伤害；null = 无变体数据）。 */
    val hpPercentMin: Double? = null,
    /** 伤害百分比上界（敌方个体值极端配置下的最大伤害；null = 无变体数据）。 */
    val hpPercentMax: Double? = null,
    /** 横幅实测技能（敌方技能区置顶 + 「实战」标记；由 UseSkill 横幅确认）。 */
    val isObserved: Boolean = false,
    /** ★ ADR-423 D1：协议实际伤害（已发生真值；与 `SkillCell.observedDamage` 同名同义）。 */
    val observedDamage: SkillCellObservedDamage? = null,
    /**
     * 通用技能（聚能等，Rust `is_common`；ADR-313 D1）。
     *
     * 愿力冲击行插在「携带技之后、通用技之前」——客户端据此定位，**禁止按技能名判定**
     * （技能名会被改名通道影响）。
     */
    val isCommon: Boolean = false,
)

/** 愿力冲击行（ADR-313）。 */
/**
 * 决策期授予技「愿力冲击」的展示模型（不并入 [OverlaySkill] 行数契约）。
 *
 * 数据来源：
 * - 我方 = 引擎 `state_json.wish_strike`（共鸣愿力强化 + 系别血脉时下发），
 *   伤害按 `index` 从`preview_skill_damages_v2` 数组对齐（同一索引空间，禁按名匹配）；
 * - 敌方 = ADR-313 P2 的威胁投影（`wish_strike_view`，`elementSource=projection`）。
 *
 * @property index 行动面下标（= `runtime_skills_for_side` 末位；-1 = 未知，不渲染）
 * @property available false = 本行被显式排除（敌方证据）⇒ 灰显 + 原因，不静默消失
 * @property carried `confirmed` / `observed` / `possible` / `excluded`
 * @property usable 本回合是否可用（我方 = 共鸣次数/冷却；**敌方 = null 未知**）
 * @property hpPercent 未应对伤害占受击方最大 HP 百分比
 * @property counterHpPercent 应对成功（对手使用状态技）伤害百分比
 * @property elementSource `protocol_blood` / `config_blood` / `counter_projection` / `observed_cast`
 * @property excludedReason 排除原因机读码（`resonance_is_evolution_power` 等）
 */
data class OverlayWishStrike(
    val index: Int = -1,
    val name: String = "愿力冲击",
    val power: Int = 0,
    val type: String = "",
    val category: String = "",
    val energyCost: Int = 0,
    val available: Boolean = true,
    val carried: String = "",
    val usable: Boolean? = null,
    val excludedReason: String? = null,
    val hpPercent: Double? = null,
    val hpPercentMin: Double? = null,
    val hpPercentMax: Double? = null,
    val counterHpPercent: Double? = null,
    val counterHpPercentMin: Double? = null,
    val counterHpPercentMax: Double? = null,
    val elementSource: String = "",
)

/** 浮窗状态效果。 */
/**
 * 一条合法动作（引擎枚举直出，非推荐）。
 *
 * 全集 = 引擎 `LegalActionGenerator` 的投影（技能 / 技能＋共鸣 / 换人 / 换人＋共鸣 /
 * 仅共鸣），合法性闸由引擎裁定；`actionId` 词法见 Rust `deep_advisor::action_id_for`。
 *
 * @property actionId 引擎动作 id：`use_skill:{idx}` 可带分支 `:light` / `:dark`，
 *   任意基础动作可带 `+resonance` 组合后缀（如 `switch_pet:{idx}+resonance`）；
 *   仅共鸣 = `resonance_only`
 * @property label 展示名（技能名〔含明/暗〕/ 换上·X / 共鸣魔法，组合追加「＋共鸣」）
 * @property energyCost 能耗（换人/共鸣为 0）
 * @property affordable 当前能量是否够付（false = 引擎会拒绝 ⇒ 实际不可选）
 */
data class LegalActionUi(
    val actionId: String,
    val label: String,
    val energyCost: Int,
    val note: String,
    val affordable: Boolean,
)

data class OverlayStatusEffect(
    val type: String = "",
    val stacks: Int = 1,
    /**
     * ADR-198：协议分类（`stat_buff|debuff|buff|mark|special_stack|unknown`；空 = 引擎行）。
     * 仅用于展示配色——界面据此区分减益（红）/印记（紫），不再靠名字猜。
     */
    val kind: String = "",
    /** ADR-255 D3：协议 buff id（0 = 引擎行 ⇒ 无官方图标）。 */
    val buffId: Long = 0L,
)

/** 浮窗能力增益/减益。 */
data class OverlayStatBuff(
    val label: String = "",
    val stacks: Int = 0,
    /** ADR-198：协议分类（空 = 引擎行，按层数正负着色）。 */
    val kind: String = "",
    /** ADR-255 D3：协议 buff id（0 = 引擎行 ⇒ 无官方图标）。 */
    val buffId: Long = 0L,
)

/**
 * ADR-244（B26）：阵亡补位候选——「换谁上」的面板数据。
 *
 * 契约与 wasm `switch_options` / FFI `battle_switch_options_json` 同名同义（L1-012）。
 * 关键诚实口径：`rankSource="unranked"` ⇒ 没有价值网，**候选不排名**（只给 HP/速度等
 * 客观事实），此时 `winRate` 必须显示「—」，禁止拿其他口径补一个胜率（L1-019）。
 */
data class ForcedSwitchUi(
    /** 是否处于补位窗口（宿主双源裁定后置真才进面板）。 */
    val active: Boolean = false,
    /** 阵亡（待换下）的精灵名；空 = 协议/引擎都未给出名字（不猜）。 */
    val deadPet: String = "",
    /** 双源互证：`engine`（引擎 pending）/ `protocol`（协议阵亡）/ `both`。 */
    val source: String = "engine",
    /** `value_net`（有估值）/ `unranked`（无价值网，不排名）。 */
    val rankSource: String = "unranked",
    /** 估值口径说明（原样展示，防冒充全局胜率）。 */
    val note: String = "",
    val candidates: List<SwitchCandidateUi> = emptyList(),
)

/** 单个补位候选。 */
data class SwitchCandidateUi(
    val pet: String = "",
    val petIndex: Int = 0,
    /** 当前 HP 百分比（0~1）。 */
    val hpPct: Double = 0.0,
    val speed: Int = 0,
    /** 补位后估值；null = 无价值网（显示「—」，不排名）。 */
    val winRate: Double? = null,
)

/** 待换人信息。 */
data class PendingSwitchInfo(    val aliveIndices: List<Int> = emptyList(),
    val isFaint: Boolean = false,
)

/**
 * 敌方精灵的完整配置（引擎输入，2026-08-26 · 阵容广场数据匹配）。
 *
 * 由 [EnemyConfigMatcher] 产出：L1 整队模板匹配或 L2 单精灵高频配置聚合。
 * - [ivs] 六维个体值（0-60，逐值精确；老数据由属性名推导 60/0）
 * - 供 [FloatingBattleEngineManager] 计算最终六维并注入 SnapBattle JSON
 */
data class EnemyPetConfig(
    val petFormUid: String,
    val natureName: String,
    val ivs: IntArray,                 // hp/attack/magic_attack/defense/magic_defense/speed
    val skillNames: List<String>,
    val bloodlineType: String?,
    val bloodlineElement: String?,
    val ivDerived: Boolean = false,
    val source: EnemyConfigSource = EnemyConfigSource.FALLBACK,
)

/** 敌方配置来源（展示/调试用）。 */
enum class EnemyConfigSource { TEMPLATE_L1, SINGLE_L2, FALLBACK }

/**
 * 敌方「可能配置」展示模型（2026-08-26；R3-5 扩 [ivs]）。
 *
 * 与 [OverlayState.enemy] 列表索引对齐；面板在敌方精灵卡片下展示
 * 「性格 / 个体加点 / 血脉 / 可能携带技能」。
 *
 * [ivs] 六维个体加点数值（顺序 hp/物攻/魔攻/物防/魔防/速度，引擎 [EnemyPetConfig.ivs] 直出；
 * 空 = 生产端未带（旧路径），HUD 推断行退回纯图标模式）。
 */
data class EnemyPossibleConfig(
    val petIndex: Int,
    val natureName: String,
    val ivBoostedStats: List<String>,
    val bloodlineLabel: String? = null,
    val skillNames: List<String> = emptyList(),
    val ivs: List<Int> = emptyList(),
)
