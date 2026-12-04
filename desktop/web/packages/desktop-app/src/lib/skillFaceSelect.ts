/**
 * ADR-454 D4/D6：技能面快照的**唯一选择口**（纯函数，node 测试直接覆盖）。
 *
 * 契约：快照 `skillFaces` 每条带 `side`；查询只按 `(side, cluster)` 命中，
 * **禁止按宠名匹配**（镜像局双方同名时名字不是身份）。旧快照无 `side` ⇒ 不可用。
 */
export type SkillFaceSide = 'my' | 'enemy';

export interface SkillFaceLike {
  side?: SkillFaceSide;
  pet: string;
  cluster: number;
  ids: number[];
  source?: string;
  confirmed: boolean;
}

export function selectSkillFace<T extends SkillFaceLike>(
  faces: readonly T[] | undefined,
  side: SkillFaceSide,
  cluster: number | null | undefined,
): T | null {
  if (!faces || typeof cluster !== 'number' || !(cluster > 0)) return null;
  return faces.find((f) => f.side === side && f.cluster === cluster) ?? null;
}

/** 只返回已确认面（`confirmed=true`）；未确认/旧快照无 side ⇒ null。 */
export function selectConfirmedSkillFace<T extends SkillFaceLike>(
  faces: readonly T[] | undefined,
  side: SkillFaceSide,
  cluster: number | null | undefined,
): T | null {
  const face = selectSkillFace(faces, side, cluster);
  return face && face.confirmed ? face : null;
}
