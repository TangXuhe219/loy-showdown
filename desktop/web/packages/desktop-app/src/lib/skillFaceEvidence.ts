/**
 * ADR-379 · 技能格证据分级（纯函数单点）——2026-11-21。
 *
 * 为什么单列：ADR-364 的「来源短签」在桌面端**按槽**取 `PanelSnapshot.skillsKind`，
 * 而桌面 Rust 适配层自述 `skills`/`skillsKind` 从未装配（`panel_truth_state.rs` 头注
 * 「v1 已知缺口」）⇒ 快照每槽恒 `none` ⇒ 3×3 板行**两侧一律标「参考」**，连协议已
 * 携带/已观测的技也不显示「已携带」（局27 用户反馈 G27-3「敌方技能为什么已经揭示的
 * 还不显示协议」的直接成因）。
 *
 * 判据改成两级（更精确的一级优先）：
 * ① 该槽有**协议面名集合**（ADR-370 锚定后的面，随 DTO 下发）⇒ 逐行按名成员判定——
 *    行在面里 = 协议/观测确认（✓ 已携带），不在 = 推断（参考）。这才治得住「一个面
 *    4 格全标协议」与「一格都不标协议」两种假象（ADR-370 未做①的落地）。
 * ② 无面名 ⇒ 沿用 `skillsKind`（carried/pool 确认；engine/assumed/none 推断）。
 * ③ 连 kind 都没有（旧壳/快照缺席）⇒ 旧口径回落：我方按带入/协议常态、敌方按推断。
 *
 * ✅ 符合 L1-019（不拿推断冒充携带）、L1-016（判定单点，渲染层只调本函数）、
 * L2-004（纯函数可单测）
 */

export type SkillFaceEvidenceResult = {
  /** observed = 协议/带入确认（UI 标「已携带」）；prior = 推断（UI 标「参考」）。 */
  evidence: 'observed' | 'prior';
  reason: 'face-membership' | 'slot-kind' | 'side-default';
};

export interface SkillFaceEvidenceInput {
  side: 'my' | 'enemy';
  /** 板行展示名（已按协议权威名/别名正名）。 */
  skillName: string;
  /** 该槽的协议面名（ADR-370 锚定后）；空数组 = 本帧无协议面证据。 */
  faceNames: readonly string[];
  /** `PanelSnapshot.skillsKind`（carried/pool/engine/assumed/none；缺省/未知串视为无）。 */
  slotKind?: string;
  /** 技能名归一（调用方注入 `canonSkillName`，避免本模块依赖真值大模块）。 */
  canon(name: string): string;
}

const CONFIRMED_KINDS = new Set(['carried', 'pool']);
const INFERRED_KINDS = new Set(['engine', 'assumed', 'none']);

export function resolveSkillFaceEvidence(input: SkillFaceEvidenceInput): SkillFaceEvidenceResult {
  const name = input.canon(input.skillName ?? '');
  const face = (input.faceNames ?? [])
    .map((n) => input.canon(n ?? ''))
    .filter((n) => n !== '');
  if (name !== '' && face.length > 0) {
    return {
      evidence: face.includes(name) ? 'observed' : 'prior',
      reason: 'face-membership',
    };
  }
  const kind = (input.slotKind ?? '').trim();
  if (CONFIRMED_KINDS.has(kind)) return { evidence: 'observed', reason: 'slot-kind' };
  if (INFERRED_KINDS.has(kind)) return { evidence: 'prior', reason: 'slot-kind' };
  // 旧壳/快照缺席：沿用历史口径（我方带入配置=确认、敌方=推断），不新增猜测。
  return {
    evidence: input.side === 'my' ? 'observed' : 'prior',
    reason: 'side-default',
  };
}
