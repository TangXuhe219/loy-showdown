/**
 * 协议/引擎事件解析（纯函数，无 JSX 依赖——供 node:test 直接消费真实链路）。
 *
 * ## 双形状（与 eventToView 的兼容口径同源）
 *
 * - 在线 wire：`{ kind, payload: {...}, phase? }`（battle-server wire.rs，payload 嵌套）；
 * - 本地引擎：字段直接在事件顶层（`battle_event_to_json` 平铺形状）。
 *
 * ## 为什么不能把扁平事件包成 `payload: {}`
 *
 * 旧实现 `payload: e.payload ?? {}` 会把本地扁平事件的**全部字段丢掉**
 * （壳对象只剩 kind/phase）⇒ 本地链路（本地 AI 对战/左右互搏）的动效计划、
 * 战报渲染都拿不到 attacker_id/damage 等任何字段——纯函数测试全绿但真实链路零命中
 * （「纯函数全绿≠会上屏」同款事故）。现在：payload 缺省 ⇒ 原样返回扁平事件，
 * 消费方按 `ev.payload ?? ev` 双形状兼容（eventToView / battleMotionPlan 同一口径）。
 */
export interface WireEvent {
  kind: string;
  payload?: Record<string, unknown>;
  phase?: string | null;
}

/** JSON 序列化事件数组 → WireEvent[]（脏项丢弃；解析失败返回空数组，不抛）。 */
export function parseEventsJson(eventsJson: string): WireEvent[] {
  try {
    const arr = JSON.parse(eventsJson) as unknown;
    if (!Array.isArray(arr)) return [];
    return arr
      .filter((e): e is WireEvent => e != null && typeof e === 'object' && typeof (e as WireEvent).kind === 'string')
      .map((e) => {
        if (e.payload != null) return { kind: e.kind, payload: e.payload, phase: e.phase ?? null };
        // 本地扁平事件：原样保留（字段在顶层），不再造 payload:{} 空壳。
        return e;
      });
  } catch {
    return [];
  }
}
