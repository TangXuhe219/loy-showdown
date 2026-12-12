/**
 * ADR-221 D2 · 显示层模式三态机（`unknown → participate | spectate`）。
 *
 * 为什么是独立叶子模块（F10 单一职责 + 零依赖）：
 * - 证据产生在 `protocolTruthFeed`（0x3bc 纪元 / 0x130b 锁招 / 回合收束），
 *   消费在镜像载荷、浮窗渲染、身份闸——放任何一方都会造出反向依赖或循环 import；
 * - 判定单源必须只有一份（L1-016）：观战误判 participate = 反馈 42 复发，
 *   参战误判 spectate = 功能整局消失，两个方向都不可接受。
 *
 * 优先级链（ADR-221 D2 原始；ADR-414 AD-3 二轮修订后见下节）：
 * **手动锁定（override，仅诊断/应急接口） > 正证粘滞（0x3bc / 0x130b 任一） > 身份直接判定
 * （角标裁决 spectate 唯一正面来源） > 置信推断（回合收束 ≥2 且正证皆无）**。
 *
 * ## 0x3bc 证据的纪元高水位设计（时序竞态规避）
 * 边界漏斗（`applyGameBoundaryCommon`）在 **0x3bc 新局 / 结算 / 停止** 三处同源复位本模块。
 * 若证据用「本局见过 0x3bc」的布尔量，漏斗复位（事件驱动）与 feed 轮询检测（3s tick）
 * 的先后不定 ⇒ 复位可能把刚记下的证据清掉（feed 先见 → 漏斗后清 → 0x130b 兜底前的
 * 整个首回合计为 unknown）。改为**会话级单调高水位**：
 * - `participateEpochHighWater`（参战水位）只增不减、跨局存活（feed 每次轮询上报纪元值）；
 * - 复位只把基线抬到当前参战水位（= 新局基线）；
 * - 0x3bc 证据 = `参战水位 > 基线`。残余竞态 = 复位恰好发生在纪元自增
 *   之后、feed 上报之前且事件漏接（补边界路径同 tick 双检测）——该窗口内丢 0x3bc 证据，
 *   由 0x130b（首次锁招）兜底升 participate，代价 ≤ 一个回合，显性接受（ADR-221 §6-3）。
 *
 * ## ADR-468 D1（2026-12-12）：参战水位与边界纪元分离
 * 官方移除 0x3bc 后（DBT-PROTO-095），fallback_1316 / turn_regression 也会抬边界纪元
 * （`assistant_protocol_seed.epochSource` 三值下奏）。**只有 `source==='starter'`（0x3bc）
 * 的上报抬参战水位**——其余来源的纪元上涨是显示会话边界，不是参战证据（观战流同样
 * 下发 0x1316；ADR-433 雪崩防复发）。水位派生性质原样保留（防漏斗复位吞证据）。
 *
 * 置信判据说明：回合收束 ≥2 = 游戏确实在打、而本机既没收到首发帧也没锁过招——
 * 观战的最小充分信号（反馈 42 会话 0x3bc/0x130b 双零 + 回合照常收束）。参战局若
 * 捕获漏 0x3bc，用户第一次锁招（0x130b）即升 participate；捕获双漏 + 用户两回合
 * 未出手（观战/挂机不可分）→ 维持 unknown（保守，不误关功能）。
 * 判据不可能 100%（ADR-221 §6-3）——~~面板头手动仲裁是最终兜底~~（ADR-414 AD-3 ③ 已废：
 * 兜底改在机制层：正证粘滞 + 多信号冗余 + 迟到单向升格，面板不再提供手动仲裁入口）。
 *
 * 复位语义：证据与手动锁定都随**局**失效（`resetViewModeForNewBattle`，
 * 挂 `resetProtocolTruthForNewGame`）。判定不可能 100%。
 *
 * ## ADR-414 AD-3 二轮修订（2026-11-26）：判定稳定化，取代「手动仲裁兜底」
 *
 * 判定只由证据推进，且**单调**（只升不降）：
 * 1. **正证粘滞**：本局命中 `0x3bc`（首发帧 / 纪元自增）或 `0x130b`（锁招）任一 ⇒ participate，
 *    本局内**不降级**——身份判定回 `spectate`（角标裁决）也不再盖掉它（`stickyParticipate`
 *    只由换局复位清除）。此前 `identityVerdict` 排在 0x3bc 之前 ⇒ 角标判观战会盖掉首发帧
 *    正证，属 AD-3 明确禁止的降级。
 * 2. **观战判据**：回合收束 ≥2 且 `0x3bc`/`0x130b` 零命中 ⇒ spectate（ADR-220 §2.4 实测）。
 *    角标裁决给出的 `spectate` 是**直接判定**（观战唯一正面来源），不等收束阈值——
 *    它是「已落定」，不是「判定中」。
 * 3. **单向升格**：迟到证据只做 unknown/spectate → participate（自愈），不做反向降级（防抖动）。
 * 4. **unknown 期不声明模式**：消费侧（浮窗）只渲染模式无关的「回合动态」，不显示任何
 *    模式文案/「判定中」角标；落定后一次性切换（参战展开功能页 / 观战换成简化面板）。
 *
 * 面板侧手动仲裁 UI 已随 ADR-414 AD-3 ③ 下线（ADR-221 D2 / ADR-268 面板人工锁定同废）；
 * `applyViewModeOverride` 仅保留为诊断/应急接口，**不再有常规 UI 入口**。
 * 判定结果留痕：`viewModeEvidenceDigest()`（诊断日志）+ 既有 RTR 原始证据位上传（ADR-230）。
 */

export type AssistantViewMode = 'unknown' | 'participate' | 'spectate';

/** 手动仲裁动作（浮窗 → 主窗）：auto = 解除锁定回自动。 */
export type ViewModeOverrideAction = AssistantViewMode | 'auto';

interface ViewModeState {
  /**
   * ADR-468 D1：**参战水位**（仅 `source==='starter'` 的 seed 上报抬升；只增不减，
   * 跨局存活——见模块头时序说明）。fallback_1316 / turn_regression 的纪元上涨**不抬它**
   * （那是显示会话边界，不是参战证据）。
   */
  participateEpochHighWater: number;
  /** 本局参战基线（复位时 = 当前参战水位；0x3bc 证据 = 参战水位超过它——ADR-468 钉死取参战侧）。 */
  participateEpochBaseline: number;
  saw0x130b: boolean;
  roundsClosed: number;
  /**
   * ADR-225 AD-1/AD-2（2026-10-29）：Rust 侧**每局身份判定**（唯一真值 = 锚点 × roster，
   * 二义时经角标裁决）。`null` = 本局尚未收到判定（不是"判非参战"）。
   *
   * 与既有证据的关系：这是**直接判定**，比 0x3bc/0x130b 的间接证据更硬，故排在它们之前；
   * 但 0x130b（本机锁招 = 我确实在操作）**优先级更高**——它是「我在打」的行动级铁证，
   * 可在身份判错（ADR-225 §5 已知偏差 A）时自愈回 participate。
   */
  identityVerdict: AssistantViewMode | null;
  override: AssistantViewMode | null;
  locked: boolean;
  /**
   * 2026-11-10（实机 18:08 局 spectate 误判）：**本局 0x3bc 证据已见**。
   * 由来：0x3bc 事件漏接自愈路径里，纪元高水位自增（读面发现 1→2）本身就是 0x3bc 的
   * 定义性证据；但旧实现随即 `epochAtBattleStart = epochHighWater` 抬基线 ⇒
   * `highWater > baseline` 恒 false——**自愈路径恰好消费掉了它本应记录的证据**，
   * 三项正向证据（0x130b=0 / identity 未出（0x132c 缺席）/ 0x3bc 被吞）同时缺席 ⇒
   * 落入 roundsClosed≥2 的 spectate 负向置信（军师停算 + 观战文案 + 首发建议不发）。
   * 修法：纪元自增时先置 `pending3xbcFromEpoch`，复位时把它转成本局的 `saw0x3bc`
   * （顺序调整——先记证据、再抬基线）。
   */
  saw0x3bc: boolean;
  /** 纪元自增待转化的 0x3bc 证据（读面发现自增 ⇒ 下一次新局复位对应的局有 0x3bc）。 */
  pending3xbcFromEpoch: boolean;
  /**
   * ADR-414 AD-3 ①（2026-11-26）：**正证粘滞**——本局已由 0x3bc / 0x130b 命中判定为
   * participate，此后任何证据（含身份判定回 spectate）都不得降级；只有换局复位清除。
   */
  stickyParticipate: boolean;
}

const state: ViewModeState = {
  participateEpochHighWater: 0,
  participateEpochBaseline: 0,
  saw0x130b: false,
  roundsClosed: 0,
  identityVerdict: null,
  override: null,
  locked: false,
  saw0x3bc: false,
  pending3xbcFromEpoch: false,
  stickyParticipate: false,
};

/**
 * feed 每次轮询上报纪元值（ADR-468 D1：带来源；幂等；只抬参战水位，同值/回退忽略）。
 *
 * 仅 `source === 'starter'`（0x3bc）记参证并抬参战水位；`fallback_1316` /
 * `turn_regression` 的纪元上涨**在此处无操作**（显示会话边界 ≠ 参战证据；观战流同样
 * 下发 0x1316，ADR-433 雪崩防复发）——边界语义由 F-84 / 停局抑制位 / 纪元自愈消费，
 * 它们直接读 seed 的 epoch 值，不经本模块。
 */
export function noteEpochForViewMode(epoch: number, source: string): void {
  if (source !== 'starter') return;
  if (Number.isFinite(epoch) && epoch > state.participateEpochHighWater) {
    // 纪元自增只能来自 0x3bc（新对局）——先记证据再抬水位（见 state.saw0x3bc 注释）。
    state.pending3xbcFromEpoch = true;
    state.participateEpochHighWater = Math.floor(epoch);
    // ADR-414 AD-3 ①：0x3bc 正证 ⇒ 本局粘滞 participate（不降级）。
    state.stickyParticipate = true;
  }
}

/** 证据②：本局 0x130b（本机锁招）已观测——「我参战了」的最硬证据。 */
export function noteEvidence0x130b(): void {
  state.saw0x130b = true;
  // ADR-414 AD-3 ①：行动级铁证 ⇒ 本局粘滞 participate（不降级）。
  state.stickyParticipate = true;
}

/** 证据③（负向置信）：回合收束 +1（收束 ≥2 且无 0x3bc/0x130b ⇒ spectate 置信）。 */
export function noteRoundClosed(): void {
  state.roundsClosed += 1;
}

/**
 * ADR-225 证据⓪：Rust 每局身份判定（`identity_verdict` 事件 / 角标裁决结果）。
 *
 * `unknown` **不写入**——它是「二义待裁决」而非「判非参战」，写成证据会覆盖后续的
 * 0x3bc/0x130b 升级路径（正是 ADR-221 §6-3 显性接受的保守语义）。
 */
export function noteIdentityVerdict(mode: AssistantViewMode): void {
  if (mode === 'unknown') return;
  state.identityVerdict = mode;
}

/** 本局身份判定的来源快照（诊断用；`null` = 尚未收到）。 */
export function getIdentityVerdict(): AssistantViewMode | null {
  return state.identityVerdict;
}

/**
 * ADR-218 B5（2026-10-30）：本局**原始证据位**（RTR 上传的 `attribution` 素材）。
 * 与 `getViewMode()` 的区别 = 不含推断与手动覆盖——服务端按 ADR-230 自行派生归属状态，
 * 客户端只交证据（L1-019 不猜）。`saw0x3bc` = 纪元高水位越过本局基线（0x3bc 新局证据）。
 */
export function getViewModeEvidence(): {
  saw0x130b: boolean;
  saw0x3bc: boolean;
  identityVerdict: AssistantViewMode | null;
} {
  return {
    saw0x130b: state.saw0x130b,
    saw0x3bc: state.saw0x3bc || state.participateEpochHighWater > state.participateEpochBaseline,
    identityVerdict: state.identityVerdict,
  };
}

/**
 * ADR-433 D1（2026-11-30）：**参战正证位**（第一步布尔）——`0x3bc` / `0x130b` 任一命中即
 * 「我在打这局」。此时角标 OCR 的任何读数（含不等、含读不出）都不得把本局判成观战。
 *
 * 为什么单独出函数：`setMyPlayerId` 的观战闸（ADR-221 D3）必须在**闸前**看这一位，
 * 而不是只看 `getViewMode()`——身份判定（角标）可能先于正证到达并落到 spectate，
 * 那一瞬间闸会误拦我方 playerId（事故局：07:41:23 角标判 spectate ⇒ setMyPlayerId 拒写
 * ⇒ 整局 myPlayerId=null ⇒ 敌方揭示/技能面/伤害推断全断）。
 */
export function hasParticipationPositiveEvidence(): boolean {
  return (
    state.stickyParticipate
    || state.saw0x130b
    || state.saw0x3bc
    || state.participateEpochHighWater > state.participateEpochBaseline
  );
}

/** 当前模式（含手动锁定；纯函数读，任何窗口态消费方一致）。 */
export function getViewMode(): AssistantViewMode {
  if (state.locked && state.override) return state.override;
  // ADR-414 AD-3 ①：正证粘滞——0x3bc / 0x130b 任一命中 ⇒ participate，本局不降级。
  // （0x130b = 行动级铁证，0x3bc = 本局首发帧；两者都排在任何推断/身份判定之前。）
  if (hasParticipationPositiveEvidence()) {
    return 'participate';
  }
  // ADR-225：Rust 每局判定（锚点 × roster / 角标裁决）——观战的唯一**直接**判定来源。
  if (state.identityVerdict) return state.identityVerdict;
  // ADR-414 AD-3 ②：回合收束 ≥2 且零正证 ⇒ spectate（负向置信，ADR-220 §2.4）。
  if (state.roundsClosed >= 2) return 'spectate';
  return 'unknown';
}

/** 手动锁定态读面（浮窗高亮「我在打/我在看」按钮用）。 */
export function getViewModeOverride(): AssistantViewMode | null {
  return state.locked ? state.override : null;
}

/**
 * 手动仲裁（ADR-221 D2 逃生门）：`'auto'` = 解除锁定回证据驱动；
 * 其余 = 置换并**锁定**（此后协议证据不再自动翻转面板，防抖动）。
 * 返回生效后的模式（供消费侧留痕）。
 */
export function applyViewModeOverride(action: ViewModeOverrideAction): AssistantViewMode {
  if (action === 'auto') {
    state.locked = false;
    state.override = null;
  } else {
    state.locked = true;
    state.override = action;
  }
  return getViewMode();
}

/** 证据快照（日志/诊断消费；与 getViewMode 同源）。 */
export function viewModeEvidenceDigest(): string {
  return (
    `mode=${getViewMode()} partEpoch=${state.participateEpochBaseline}→${state.participateEpochHighWater}` +
    ` 0x130b=${state.saw0x130b ? 1 : 0} identity=${state.identityVerdict ?? '-'}` +
    ` roundsClosed=${state.roundsClosed}` +
    ` override=${state.locked ? state.override : '-'}` +
    ` saw3bc=${state.saw0x3bc ? 1 : 0} sticky=${state.stickyParticipate ? 1 : 0}`
  );
}

/**
 * 新对局复位：本局证据（0x130b/收束计数/手动锁定）清零，纪元基线抬到当前高水位
 * （见模块头——只抬基线不降高水位，防漏斗复位吞掉 0x3bc 证据）。挂
 * `resetProtocolTruthForNewGame`（0x3bc 新局 / 结算 / 停止三处同源）。
 *
 * 2026-11-10：纪元自增（读面）先经 `pending3xbcFromEpoch` 转成本局的 `saw0x3bc`
 * ——自愈路径（事件漏接、靠读面发现纪元自增）不再把证据连同基线一起消费掉
 * （实机 18:08 局 spectate 误判根因，见 state.saw0x3bc 注释）。
 * 结算/停止触发的复位：pending 通常为 false ⇒ 新局 saw0x3bc=false（诚实——那局
 * 尚未见 0x3bc）；下一局 0x3bc 到达会重新置位。
 */
export function resetViewModeForNewBattle(): void {
  state.saw0x3bc = state.pending3xbcFromEpoch;
  // ADR-414 AD-3 ①：粘滞标记随局失效——新局只剩它自己到手的 0x3bc 证据，
  // 上一局的 participate 不得跨局继承（换局复位）。
  state.stickyParticipate = state.saw0x3bc;
  state.pending3xbcFromEpoch = false;
  // ADR-468 D1（钉死选择）：基线 ← **参战水位**现值（不是边界纪元现值——参证判据
  // 只关心参战侧；fallback/turn_regression 抬的边界纪元与本模块无关）。
  state.participateEpochBaseline = state.participateEpochHighWater;
  state.saw0x130b = false;
  state.identityVerdict = null;
  state.roundsClosed = 0;
  state.override = null;
  state.locked = false;
}
