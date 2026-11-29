/**
 * 可见性闸门（E-19 本体 / B-16 行为契约）——**真值派生面板显示值的唯一落板入口**。
 *
 * 契约来源：
 * - 《协议数据提取真值回路_实施规范_v1》§4.7（用户 Q-2 原文：「显示出来的结果需要适度模拟纯视觉的
 *   方案，在真正的横幅和技能出现之后才能够显示在面板上」）；
 * - 《悬浮助手_线B1_协议真值注入与可见性闸门_实施规范_20260918》§8.3（判据口径，2026-09-18 裁定）。
 *
 * 语义：
 * - 真值派生的**面板显示值**（槽位名 / 敌方配置 / 回合号）落面板前，必须已检出对应**视觉可见信号**；
 * - 判据不满足 ⇒ 真值**缓存不显示（不丢弃）**，可见信号到达后按序（FIFO）补落板（§8.3-3）；
 * - **视觉识别自身结果不受本闸门约束**（视觉本就不抢跑，§8.3-4）；
 * - **离线回放同口径**（§8.3-5）：回放 / 测试夹具同样经本模块放行，**禁止回放直通**。
 *
 * 为何是独立叶子模块：判据须被识别链（`assistantAutoPoller`）与后续面板 / 回放侧共享；沿用
 * `lineupPanelGate` 先例抽为**零依赖叶子模块**，两侧各自单向引用，避免双向 import 形成 ESM 循环。
 *
 * D-07（L1-019 债表）收敛口径：闸门是**唯一显示入口（禁止旁路）**——任何真值派生显示值都只能经
 * [`requestTruthRelease`] 判定后落板；本模块**不提供绕过判据的出口**。
 *
 * 现状（2026-09-19）：本链路尚**不存在真值直显路径**——协议真值当前只作 B1-1 候选人白名单约束
 * （匹配前排除，非显示值）与无消费方的 `turnHint`。故闸门在识别点按构造恒放行，**不改变现有行为**，
 * 价值 = 后续收紧（如「仅横幅帧放行」）的**单点旋钮** + 留痕（§8.5-1 B2 未落地）。
 */

/** 帧产物快照：闸门判据的**唯一输入**（§8.3-6：后续收紧口径只改谓词一处，消费方不动）。 */
export interface TruthVisibilitySnapshot {
  /** 槽位级可见信号①：该帧横幅解析成功（`battleBannerParser` 既有产出）。 */
  isBannerFrame: boolean;
  /** 槽位级可见信号②（取反）：dHash 哨兵判定本帧处于**静态跳变期**（画面没动）。 */
  frameIsStatic: boolean;
  /** 对局级可见信号：`sceneVoter` 稳定为战斗场景。 */
  sceneStableBattle: boolean;
}

/**
 * 单一纯谓词：真值派生显示值**是否允许落板**（§8.3 判据 1 + 2，宽进严出）。
 *
 * 三条任一成立即放行：①横幅解析成功；②画面在动（非静态跳变期）；③场景投票已稳定为战斗。
 * 后续若要收紧（如「仅横幅帧放行」），**只改本函数一处**。
 */
export function shouldReleaseTruthToPanel(snap: TruthVisibilitySnapshot): boolean {
  return snap.isBannerFrame || !snap.frameIsStatic || snap.sceneStableBattle;
}

/** 待落板真值条目（载荷对闸门不透明：闸门只判时序，不解释内容）。 */
export interface PendingTruth {
  /** 溯源标识（留痕用，如 `turn_hint` / `slot_name:my:3`）。 */
  readonly key: string;
  /** 待落板载荷（JSON 字符串，形态由消费方定义）。 */
  readonly json: string;
}

/** FIFO 真值缓存：判据不满足时暂存（**不丢弃**），可见信号到达后按序补落板。 */
const pendingTruths: PendingTruth[] = [];

/**
 * 真值落板**唯一入口**（D-07「禁止旁路」）。
 *
 * 放行 ⇒ 返回 `true`（调用方立即落板）；拦截 ⇒ 入 FIFO 缓存并返回 `false`（**不丢弃**）。
 */
export function requestTruthRelease(item: PendingTruth, snap: TruthVisibilitySnapshot): boolean {
  if (!shouldReleaseTruthToPanel(snap)) {
    pendingTruths.push(item);
    return false;
  }
  return true;
}

/**
 * 可见信号到达时按序（FIFO）取出全部待落板真值；判据不满足则返回空数组（继续缓存）。
 *
 * 返回值为**待落板载荷**，调用方必须按其形态落板——**取出即视为已落板，禁止丢弃**
 * （否则违反 §8.3-3「不丢弃」）。
 */
export function drainReleasableTruths(snap: TruthVisibilitySnapshot): PendingTruth[] {
  if (!shouldReleaseTruthToPanel(snap)) return [];
  return pendingTruths.splice(0, pendingTruths.length);
}

/** 待落板真值条数（留痕 / 测试断言用）。 */
export function pendingTruthCount(): number {
  return pendingTruths.length;
}

/** 新对局边界复位（与会话边界同源调用；禁跨局残留）。 */
export function resetTruthGate(): void {
  pendingTruths.length = 0;
}
