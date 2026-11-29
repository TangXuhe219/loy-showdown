// 本文件由 tools/gen_skill_classes.py 从种子库生成，**禁止手改**。
// 重新生成：python tools/gen_skill_classes.py
// 判定口径与 Rust 产物（core/protocol-wire/src/skill_classes_generated.rs）同源。

export const DETACH_SKILLS: ReadonlyArray<readonly [number, string]> = [
  [7021130, '吓退'],
  [7030290, '移花接木'],
  [7040240, '高温回火'],
  [7050260, '泡沫幻影'],
  [7080250, '遁地'],
  [7110220, '闪击折返'],
  [7110270, '加大功率'],
  [7110280, '集中'],
  [7110360, '过载回路'],
  [7110370, '远程访问'],
  [7110390, '强制重启'],
  [7130220, '掩护'],
  [7150200, '羽刃'],
  [7150270, '风隐'],
  [7160270, '击鼓传花'],
  [7180190, '恶意逃离'],
  [7999141, '踏雷'],
  [9000007, '闪光弹'],
  [9000019, '离魂术'],
  [9000021, '观测者效应'],
  [9000024, '无风'],
  [9000037, '重启'],
];

export const SWIFT_SKILLS: ReadonlyArray<readonly [number, string]> = [
  [7150080, '翼击'],
  [7150110, '龙卷风'],
  [7150150, '风墙'],
  [7150260, '飞羽'],
  [7150300, '羽化加速'],
  [9000002, '惊鸿一瞥'],
];

const DETACH = new Set(DETACH_SKILLS.map(([, n]) => n));

const SWIFT = new Set(SWIFT_SKILLS.map(([, n]) => n));

const DETACH_IDS = new Set(DETACH_SKILLS.map(([id]) => id));

const SWIFT_IDS = new Set(SWIFT_SKILLS.map(([id]) => id));

/** 脱离/返场类：换人行需回溯到该技能所在回合。 */
export function isDetachSkill(name: string | null | undefined): boolean {
  return !!name && DETACH.has(name);
}

/** 迅捷类：先换人后技能同回合，禁止回溯。 */
export function isSwiftSkill(name: string | null | undefined): boolean {
  return !!name && SWIFT.has(name);
}

/** 按技能 id 判定脱离/返场类（协议行只有 id 时用这个）。 */
export function isDetachSkillId(id: number | null | undefined): boolean {
  return typeof id === 'number' && DETACH_IDS.has(id);
}

/** 按技能 id 判定迅捷类。 */
export function isSwiftSkillId(id: number | null | undefined): boolean {
  return typeof id === 'number' && SWIFT_IDS.has(id);
}
