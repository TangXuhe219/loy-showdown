/**
 * 反馈载荷超限截断（ADR-337）——**纯函数，零依赖**，便于脱离浏览器/WASM 单测。
 *
 * 口径（L1-019）：超限**不静默丢**——从最早的回合开始丢，并写 `truncated` / `droppedTurns`；
 * 极端情况连事件也丢，只留回合号，让 admin 一眼看出「这份载荷被截过」。
 */

/** 单次上报的载荷上限（服务端同值校验）。 */
export const FEEDBACK_PAYLOAD_MAX_BYTES = 2 * 1024 * 1024;

/** UTF-8 字节数（服务端按字节限长，不能用字符数估算）。 */
export function utf8Bytes(text: string): number {
  if (typeof TextEncoder !== 'undefined') return new TextEncoder().encode(text).length;
  // 兜底（Node 旧环境）：按码点估算
  let bytes = 0;
  for (const ch of text) {
    const cp = ch.codePointAt(0) ?? 0;
    bytes += cp <= 0x7f ? 1 : cp <= 0x7ff ? 2 : cp <= 0xffff ? 3 : 4;
  }
  return bytes;
}

export interface TurnBatch {
  turn: number;
  events: unknown[];
}

/**
 * 把 `turns` 裁进预算（就地返回新数组 + 标记）。
 *
 * @param serialize 序列化函数（测试可注入计数器以模拟超大载荷）
 */
export function truncateTurnsToBudget<T extends { turns: TurnBatch[] }>(
  payload: T,
  serialize: (p: T) => string = (p) => JSON.stringify(p),
  maxBytes: number = FEEDBACK_PAYLOAD_MAX_BYTES,
): T & { truncated?: true; droppedTurns?: number } {
  if (utf8Bytes(serialize(payload)) <= maxBytes) return payload;

  const turns = [...payload.turns];
  let dropped = 0;
  let candidate: T = { ...payload, turns };
  while (turns.length > 1 && utf8Bytes(serialize(candidate)) > maxBytes) {
    turns.shift();
    dropped += 1;
    candidate = { ...payload, turns };
  }
  // 极端：单回合仍超限 ⇒ 丢事件内容，只留回合号。
  if (utf8Bytes(serialize(candidate)) > maxBytes) {
    candidate = { ...payload, turns: turns.map((t) => ({ turn: t.turn, events: [] })) };
  }
  return { ...candidate, truncated: true, droppedTurns: dropped };
}
