/**
 * 悬浮助手 · **显示会话**（DisplaySession）单一权威（ADR-127 §4 步骤 2 · 2026-10-16 用户拍板）。
 *
 * 为什么存在：F-84 定案的深层根因 = 「显示」缺一层模型——可见性由"最后一条载荷"派生、清屏与
 * 真实数据同通道、采集生命周期与显示生命周期混用、6 个独立权威（主窗 running/battleGateOpen/
 * protocolCardEnabled、浮窗 phase、lineupPanelGate、桥补帧缓存）互相看不见。本模块把
 * **显示会话**显式建模为主窗单点持有的状态 + **纪元号（epoch）**，供：
 *   ① 生产侧（桥/镜像/轮询/识别链）咨询「当前是否有显示会话」——**数据到达不得自行开视图**
 *     （用户口径 2026-10-16：只有点球入场才有显示会话）；
 *   ② 载荷盖纪元戳（桥统一盖）——浮窗丢弃旧纪元载荷，取代 turn>3 陈旧卡拒收 / 60s·90s TTL
 *     复活等时序补丁（**旧纪元的迟到载荷在任何路径下都不能复活显示**）；
 *   ③ **显示结束 与 记账结束 分离**（用户 2026-10-16 裁定）——对局结束的**权威标准**
 *     （记账层）= 协议 0x132c 结算 / 手动结束（既有不变）；显示层可在边界处独立收尾
 *     （新局 0x3bc / 结算 / 停止），**引擎判终局不驱动任何结束**（裁定原文：「引擎结束受限于
 *     回合阵亡命格减少数据的正确性，而这中间经过很多手消费和代码，不能保证像协议的结束信号
 *     那样绝对正确，所以不应该作为真正的结束标准」）——引擎侧只留痕（见
 *     `assistantBattleMirror.snapshotToMirrorJson` 的「辅助判据·不采信」日志）。
 *
 * 纪元语义（**只在关闭时自增**，因此无需独立的开启广播）：
 *   - 会话 N 的载荷纪 = E；关闭 → E+1 并随 hide 广播 → 浮窗记 maxEpoch=E+1，**在飞载荷（E）被丢弃**；
 *   - 下一个会话复用 E+1（浮窗守卫为 `<`，等值放行）——浮窗漏收任何广播也能由首条载荷自愈。
 *
 * 零依赖叶子模块（对齐 lineupPanelGate 先例；桥/镜像/轮询/识别链各自单向引用，不形成循环）。
 * 本模块跑在**主窗**；浮窗是独立 webview，只能经载荷/事件的纪元戳参与，**禁止**在浮窗侧重建本状态。
 */

/** 显示会话是否已开启（用户点球入场置开；结算/停止/新局边界置关）。 */
let open = false;
/**
 * 显示纪元（显示会话代号）。**只在 `closeDisplaySession` 时自增**——关一次即宣告"此号之前的
 * 一切载荷作废"，而新会话沿用新号，故不需要开启广播。
 */
let epoch = 0;

/** 最近一次开启/关闭的原因与时刻（诊断留痕；`diagLog` 由调用方负责，本模块保持零依赖）。 */
export interface DisplaySessionSnapshot {
  open: boolean;
  epoch: number;
  lastReason: string;
}
let lastReason = 'init（未开启）';

/** 开启显示会话（用户入场：点球开局 / `running=true`）。幂等：已开则只更新原因。 */
export function openDisplaySession(reason: string): void {
  open = true;
  lastReason = `open:${reason}`;
}

/**
 * 关闭显示会话（结算 / 停止 / 新局边界）。**纪元自增**：关闭前的一切载荷纪元作废。
 * 幂等：重复关闭会重复自增（无害——浮窗只取 max，且每次关闭都伴随一次 hide 广播）。
 */
export function closeDisplaySession(reason: string): void {
  open = false;
  epoch += 1;
  lastReason = `close:${reason}`;
}

/** 当前是否有显示会话（生产侧闸门查询点）。 */
export function isDisplaySessionOpen(): boolean {
  return open;
}

/** 当前显示纪元（载荷盖戳 / hide 广播携带）。 */
export function getDisplayEpoch(): number {
  return epoch;
}

/** 快照（诊断日志用；不暴露可变引用）。 */
export function getDisplaySessionSnapshot(): DisplaySessionSnapshot {
  return { open, epoch, lastReason };
}

/**
 * 载荷纪元盖戳（桥统一调用，assistant 来源载荷专用）。
 *
 * 实现 = 解析 JSON → 写入 `displayEpoch` → 重新序列化；解析失败按原串返回（不阻断推送，
 * 仅失去该载荷的纪元保护——如实降级，不静默伪装成功）。
 */
export function stampDisplayEpoch(json: string): string {
  try {
    const obj = JSON.parse(json) as Record<string, unknown>;
    if (!obj || typeof obj !== 'object') return json;
    obj.displayEpoch = epoch;
    return JSON.stringify(obj);
  } catch {
    return json;
  }
}
