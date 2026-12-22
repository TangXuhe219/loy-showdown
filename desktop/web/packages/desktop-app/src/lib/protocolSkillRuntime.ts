/**
 * ADR-459 P2-1：协议技能回合态 → 真值行 `skillRuntime` 载荷（纯函数单点）。
 *
 * 输入 = 回合观测 creature 动态技能栏（`PetSkillRoundData` 的 state/cdRound）+
 * `state.f35 chargingSkillId`；输出去程由 Rust `protocol_apply::apply_skill_runtime_truth`
 * 消费。技能 id → 引擎名由调用方注入 `nameOf`（桌面 = `protocolSkillNameOf` 单点），
 * 解析不到名字时**不带 name 键**（Rust 侧记 incomplete，不猜）。
 */
export interface ProtocolSkillRuntimeSkill {
  skillId?: number | null;
  state?: number | null;
  cdRound?: number | null;
}

export interface ProtocolSkillRuntimeCreature {
  chargingSkillId?: number | null;
  dynamicSkills?: ProtocolSkillRuntimeSkill[] | null;
}

/**
 * 组装单只 creature 的 `skillRuntime`；动态技能栏为空/不存在 ⇒ `undefined`
 * （= 未观测，不得伪造成「无冷却/未蓄力」）。
 */
export function buildSkillRuntimePayload(
  creature: ProtocolSkillRuntimeCreature,
  nameOf: (skillId: number) => string | null | undefined,
): Record<string, unknown> | undefined {
  const dyns = creature.dynamicSkills ?? [];
  if (dyns.length === 0) return undefined;
  const chargingId =
    typeof creature.chargingSkillId === 'number' && Number.isFinite(creature.chargingSkillId)
      ? creature.chargingSkillId
      : undefined;
  const chargingName =
    chargingId != null && chargingId > 0 ? nameOf(chargingId) || undefined : undefined;
  const skills = dyns.map((d) => {
    const id = Number(d.skillId);
    const name = Number.isFinite(id) && id > 0 ? nameOf(id) || undefined : undefined;
    return {
      ...(Number.isFinite(id) && id > 0 ? { skillId: id } : {}),
      ...(name ? { name } : {}),
      ...(typeof d.state === 'number' ? { state: d.state } : {}),
      ...(typeof d.cdRound === 'number' ? { cdRound: d.cdRound } : {}),
    };
  });
  return {
    observed: true,
    ...(chargingId != null ? { chargingSkillId: chargingId } : {}),
    ...(chargingName ? { chargingSkillName: chargingName } : {}),
    skills,
  };
}
