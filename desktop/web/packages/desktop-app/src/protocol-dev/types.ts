// @theme-fixed: 调试/标定页高对比标注色，非用户主题面（不随主题切换）
/**
 * 协议开发者视图 · 契约类型（ADR-213 · 2026-10-29）。
 *
 * 来源是 Rust 侧 `protocol_dev.rs` 的出参（`#[serde(rename_all = "camelCase")]`）与
 * `protocol-wire::pb_tree` 的字段树。本窗不 import 任何生产模块（对齐 ADR-095/ADR-098
 * 调试窗纪律：纯视图 + 命令轮询，避免第二个生产实例）。
 */

/** 帧类别（与 Rust `protocol_dev::kind` 常量同名同义）。 */
export type FrameKind = 'decoded' | 'undecryptable' | 'key_missing' | 'tgcp_invalid';

/** 三个观察面（一页一问题：流=到了什么 / 帧=字节结构 / 解析状态=我们理解成什么）。 */
export type DevTab = 'stream' | 'frame' | 'state';

/** 载荷来源（决定详情面口径标注）。 */
export type PayloadKind = 'proto' | 'cipher' | 'plaintext';

export interface DevFrameMeta {
  seq: number;
  /** 采集时刻（微秒，协议帧钟；null = 反查失败，如实留空不填 0）。 */
  tWallUsec: number | null;
  msgType: number | null;
  /** `0x131a` 形式；无 msg_type = `-`。 */
  opcode: string;
  /** 语义标签（未建模帧显式标「未建模」，不是猜测）。 */
  label: string;
  direction: string;
  kind: FrameKind;
  payloadKind: PayloadKind;
  byteLen: number;
  protoLen: number | null;
  /** 0x3bc 已按已知令牌路径遮蔽。 */
  redacted: boolean;
  /** 超过单帧上限，字节未保留（只剩元数据）。 */
  bytesDropped: boolean;
}

export interface DevTail {
  frames: DevFrameMeta[];
  oldest: number;
  newest: number;
  evicted: number;
  total: number;
  totalBytes: number;
  maxFrameBytes: number;
}

/** 字段树节点（`pb_tree` 输出；`heuristic` = 嵌套子消息为推断，不是契约语义）。 */
export interface PbNode {
  no: number;
  wire: number;
  /** tag 起始偏移（proto 区绝对，与 hexdump 同坐标系）。 */
  offset: number;
  /** 字段总跨度（tag + 长度前缀 + 值）。 */
  size: number;
  /** 值载荷起点（跳过 tag/长度前缀；ADR-323）。 */
  valueOffset?: number;
  /** 值载荷长度（ADR-323）。 */
  valueSize?: number;
  kind: 'varint' | 'text' | 'bytes' | 'message' | 'group' | 'unknown';
  value?: string;
  text?: string;
  textTruncated?: boolean;
  hex?: string;
  hexTruncated?: boolean;
  bytes?: number;
  heuristic?: boolean;
  depthLimit?: boolean;
  ok?: boolean;
  reason?: string;
  stop?: number;
  consumed?: number;
  fields?: PbNode[];
}

export interface PbTree {
  ok: boolean;
  reason?: string;
  stop?: number;
  consumed?: number;
  length?: number;
  truncated?: boolean;
  error?: string;
  fields: PbNode[];
}

/** hexdump 一行（16 字节；`hex` 为小写无分隔，`len` = 本行字节数）。 */
export interface HexRow {
  offset: number;
  hex: string;
  ascii: string;
  len: number;
}

/** 一帧的我方纯解码结果分区（`json` 为解码器自己产出的 JSON 字符串）。 */
export interface SemanticsSection {
  label: string;
  json: string;
  /** 结果超过单区上限，`json` 已省略。 */
  truncated: boolean;
  bytes: number;
}

export interface DevFrameDetail {
  meta: DevFrameMeta;
  tree: PbTree;
  hexRows: HexRow[];
  hexBytes: number;
  totalBytes: number;
  semantics: SemanticsSection[];
  semanticsNote: string | null;
  exportHint: string;
}

/** `assistant_protocol_dev_caches` 返回面。 */
export interface CachesSnapshot {
  /** 各解析缓存（`null` = 本局未写入）。 */
  caches: Record<string, unknown>;
  capture: { status: string; degraded_reason?: string | null; degradedReason?: string | null } | null;
  ledger: unknown;
  epoch: number;
  enemyHiddenAtStart: boolean;
}
