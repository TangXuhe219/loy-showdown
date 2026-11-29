/**
 * 协议段技能名表——**权威覆盖**（命中即覆盖图鉴/习得表名；protocolTruthFeed 与 Overlay
 * 修正弹层共用，单一来源 L1-016）。条目分四类：
 * 1. 引擎通用动作：`7000010` = **聚能**（引擎通用充能，不在 DB 技能表；CORR-BATTLE-014：
 *    聚能非迅捷、占完整回合、可被打断）。
 * 2. **应对触发通道 = 原id+1**（CORR-BATTLE-015，用户 2026-10-04 终裁）：应对类技能
 *    应对成功触发 = base+1 id，主动施放 = base id。显示格式「应对！技能名」。
 * 3. 图鉴错名修正：`7130330` 图鉴标「虫蛊」实为**振翅**（定向实验局定案；真虫蛊 = 7130280）。
 * 4. **愿力冲击变体族**（ADR-114 A2，2026-10-14 用户拍板方案 A）：7700001..19（核心，
 *    威力 80）/ 7700101..119（应对版，威力 200）与 skill_dam_type 2..20 严格顺排——
 *    id 即系别事实；dam_type→系别 18/20 校准（DBT-PROTO-015：1/7 未定禁猜回落裸名）。
 *    系别后缀只是展示标注：喂引擎前归一成裸名「愿力冲击」（见 `protocolSkillNameToEngine`）。
 *
 * 修正弹层候选池并入本表（2026-10-13 用户反馈第 2 条：聚能不在图鉴技能池 ⇒ 修正弹层
 * 搜不到「聚能」改不了——通用动作/应对通道名必须可选）。
 */

/** dam_type → 系别名（types.json 中文名同口径；1/7 两槽未定不入——禁猜）。 */
const WISH_ELEMENT_BY_DAM_TYPE: Record<number, string> = {
  2: '普通', 3: '草', 4: '火', 5: '水', 6: '光', 8: '地', 9: '冰', 10: '龙',
  11: '电', 12: '毒', 13: '虫', 14: '武', 15: '翼', 16: '萌', 17: '幽', 18: '恶',
  19: '机械', 20: '幻',
};

/** 愿力变体 id → 显示名；非变体返回 null。未知系别槽（dam_type 1/7）回落裸名。 */
export function wishVariantLabel(skillId: number): { name: string; short: string } | null {
  const core = skillId >= 7700001 && skillId <= 7700019;
  const counter = skillId >= 7700101 && skillId <= 7700119;
  if (!core && !counter) return null;
  const damType = core ? skillId - 7700001 + 2 : skillId - 7700101 + 2;
  const element = WISH_ELEMENT_BY_DAM_TYPE[damType];
  const base = counter ? '应对！愿力冲击' : '愿力冲击';
  return element
    ? { name: `${base}（${element}系）`, short: `愿·${element}` }
    : { name: base, short: '愿·?' };
}

/** 应对变体名前缀（协议原名写法；与引擎 `BattleSkillSpec::COUNTER_SKILL_PREFIX` 同一字面）。 */
const COUNTER_SKILL_PREFIX = '应对！';

/**
 * 协议显示名是否为**应对变体**（= 本次施放走了应对触发通道，按应对成功结算）。
 *
 * 与引擎 `BattleSkillSpec::is_counter_variant_name` 同口径。数据面完备性（2026-11-24 全表
 * 核对）：`skill_id_alias.counterPairs` 198 对，SKILL_CONF 给这 198 个 id 登记的名字**全部**
 * 带「应对！」前缀（零裸名）。消费方：信念事件的 `counter_success` 标记（ADR-404）。
 */
export function isCounterVariantSkillName(name: string): boolean {
  return (name ?? '').trimStart().startsWith(COUNTER_SKILL_PREFIX);
}

/**
 * 协议显示名 → 引擎技能名（ADR-404 · 2026-11-24 实机「敌方愿力冲击 428 伤害被拒收」）。
 *
 * 协议观测来的技能名带两类**纯展示**修饰，引擎技能面里都没有：
 * - 应对前缀「应对！X」（应对触发通道，原 id + 1）；
 * - 愿力系别后缀「愿力冲击（武系）」/「应对！愿力冲击（武系）」（77000xx 变体，id 即系别）。
 * 引擎里对应的是基础名「X」/「愿力冲击」。信念观测按名查携带面时若不归一 ⇒ 恒 miss ⇒
 * `rejected skill not carried by attacker` ⇒ 该次伤害永不进信念链。
 *
 * 剥离顺序：先去「应对！」前缀，再去「（…系）」后缀。只剥**首尾**的规范修饰，
 * 中间的同名片段不动（不是协议写法）。
 *
 * **引擎级单点在 Rust** `BattleSkillSpec::base_skill_name`（前缀 + 系别后缀都剥）：wasm / ffi /
 * Android 三条路都经它归一。本函数是同口径的 TS 镜像，仅供 TS 侧**本地**用途——喂信念前
 * 把名字归一（冗余但无害）+ 按名查引擎预览行（预览名无修饰）。两侧测试向量钉死一致。
 */
export function protocolSkillNameToEngine(name: string): string {
  let s = (name ?? '').trim();
  if (s.startsWith(COUNTER_SKILL_PREFIX)) s = s.slice(COUNTER_SKILL_PREFIX.length);
  // 「（X系）」全角括号 + 单个系别名 + 「系」；仅在末尾。
  s = s.replace(/（[^（）]{1,4}系）$/, '');
  return s;
}

export const PROTOCOL_BUILTIN_SKILL_NAMES: Record<number, string> = {
  7000010: '聚能',
  // 等待（眩晕回合的强制空动作）：pak 技能表 7000012「精灵无法释放任何技能」。
  // 2026-10-31 用户实机：眩晕回合协议确实发施放事件 skillId=7000012，旧别名表把它
  // 折成「赋予效果用技能」⇒ 回合动态显示成莫名技能。**放名字，但不进携带技能面**
  //（展示面过滤按 id 段 7000012..7000139 生效，见 protocolTruthFeed isPlaceholderSkillDisplay）。
  7000012: '等待',
  7140091: '应对！斩断',
  7080131: '应对！地刺',
  7050201: '应对！水刃',
  7130321: '应对！虫结阵',
  7130330: '振翅',
  // 愿力冲击变体族（38 条，id 即系别；下方循环并入）。
};
for (let id = 7700001; id <= 7700019; id += 1) {
  const label = wishVariantLabel(id);
  if (label) PROTOCOL_BUILTIN_SKILL_NAMES[id] = label.name;
}
for (let id = 7700101; id <= 7700119; id += 1) {
  const label = wishVariantLabel(id);
  if (label) PROTOCOL_BUILTIN_SKILL_NAMES[id] = label.name;
}
