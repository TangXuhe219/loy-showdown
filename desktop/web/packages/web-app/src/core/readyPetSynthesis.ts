/**
 * ReadyStage 首发确认精灵预览合成（D4/D2 · 会话V）
 *
 * 从队伍槽位 + 图鉴（petCatalog）+ 技能库（skillCatalog）合成完整 ReadyPet：
 * 六维与服务端入场口径一致（基础种族值 + **满个体 balancedIvs** + 性格修正，对齐
 * teamToServerSpec 上报语义与 Dart battle_state_mapper._initPetBattleState），
 * 空/未知技能回填撞击兜底——保证 ready 详情卡展示值 = 服务端实际入场值。
 * 注意：在线对局不传个体值，服务端恒按满个体展开，故此处**不得**用槽位实际个体值，
 * 否则展示值与实战值分叉（2026-09-10 修复）。
 *
 * 消费方：
 * - OnlineMatchmakingPage（入队前持久化，复用已加载目录走 readyPetsFromTeam）
 * - CustomRoomPanel（进房时机一行接入，走自加载版 buildReadyPets；目录内存缓存幂等）
 */
import type { PetFamily, PetFormEntry } from '../data/petCatalog';
import { loadPetCatalog, petAvatarUrl } from '../data/petCatalog';
import type { SkillEntry } from '../data/skillCatalog';
import { loadSkillCatalog } from '../data/skillCatalog';
import type { Team } from '../data/teamStore';
import { balancedIvs, calculatePetStats, parseNatureModifier, type Stats } from '../wasm/damageCore';
import { slotBloodlineToWasm } from './teamToWasm';
import type { ReadyPet, ReadyPetSkillPreview } from '../stores/onlineBattleStore';

/** 撞击兜底预览行（对齐 teamToServerSpec.TACKLE_SKILL 的展示字段） */
const TACKLE_PREVIEW: ReadyPetSkillPreview = {
  name: '撞击',
  type: 'normal',
  power: 40,
  category: 'physical',
  cost: 2,
};

/**
 * 槽位精灵 → 形态解析（**单点链** · 2026-10-30 修复「选 N 上 N-1」索引域分叉）。
 *
 * 解析顺序：familyId 精确命中 →（formId 精确 / 主形态回落）；family 查不到
 * （目录滞后/脏数据）→ formId 精确 → 名字兜底 → null（丢槽）。
 *
 * 全部「队伍槽 → 精灵列表」的构建方（AI 对战页 WASM 精灵 / 首发确认页 ReadyPet 预览 /
 * 左右互搏 WASM 精灵）**必须走本函数**，保证三处列表同构 —— 首发确认页选中的
 * 压缩下标才能与对战页引擎入参一一对应（此前三处过滤口径各自为政，确认页
 * 第 N 只可映射到对战页第 N-1 只）。
 */
export function resolveSlotForm(
  slotPet: { familyId: number; formId?: number | null; name: string },
  catalog: PetFamily[],
  formMap: Map<number, PetFormEntry>,
): PetFormEntry | null {
  const family = catalog.find((f) => f.id === slotPet.familyId);
  if (family) return family.forms.find((f) => f.formId === slotPet.formId) ?? family.mainForm;
  if (slotPet.formId) {
    const byFormId = formMap.get(slotPet.formId);
    if (byFormId) return byFormId;
  }
  return [...formMap.values()].find((f) => f.petName === slotPet.name) ?? null;
}

/** 技能图鉴条目 → 预览行（威力 null = 变化技能 → 0；能耗真值透传，0 能耗保留 0） */
function skillToPreview(s: SkillEntry): ReadyPetSkillPreview {
  return { name: s.name, type: s.type, power: s.power ?? 0, category: s.category, cost: Math.max(0, s.costBase) };
}

/**
 * 队伍 → 完整 ReadyPet 预览（需外部提供图鉴家族/形态查找表与技能库，供已加载目录的页面
 * 零重复加载）。槽位缺精灵/形态解析失败跳过；id 规则 = `${slotPet.name}-${slotIndex}`，
 * 与服务端 spec.id 一致（req_confirm_starter 按 id 定位首发索引）。
 * 2026-10-30：签名加 catalog（resolveSlotForm 单点链需要家族字典；旧 3 参调用方已同步更新，
 * DraftLivePage 旧调用曾把 catalog 误传 formMap 位 → 运行时 TypeError 进不了对战，一并修复）。
 */
export function readyPetsFromTeam(
  team: Team,
  catalog: PetFamily[],
  formMap: Map<number, PetFormEntry>,
  skillMap: Map<number, SkillEntry>,
): ReadyPet[] {
  const pets: ReadyPet[] = [];
  team.slots.forEach((slot, i) => {
    const slotPet = slot.pet;
    if (!slotPet) return;
    // 形态解析走 resolveSlotForm 单点链（与 AI 对战页/左右互搏 WASM 精灵构建同构，
    // 保证首发确认下标 = 引擎入参下标；2026-10-30 前 formId 查不到直接丢槽，列表可与
    // 对战页错位）。注意 formId 空时按 family 主形态回落（旧名字兜底仅作 family 缺失
    // 兜底），与实战入场形态一致。
    const form = resolveSlotForm(slotPet, catalog, formMap);
    if (!form) return;
    // 与服务端 convert.rs::effective_stats 同口径：满个体 + 性格（在线协议不传个体值）。
    const st = calculatePetStats(
      form.baseStats,
      balancedIvs(),
      parseNatureModifier(slotPet.nature),
    ) as Stats;
    const picked = (slotPet.skills ?? [])
      .map((sid) => skillMap.get(sid))
      .filter((s): s is SkillEntry => Boolean(s))
      .map(skillToPreview);
    // 会话BA（P3）：血脉（对齐 teamToServerSpec.slotBloodlineToWasm 口径——
    // 'leader'=首领 / 'type:x'=系别；供在线精灵卡己方血脉徽章按 pet id 反查）
    const blood = slotBloodlineToWasm(slotPet.bloodline);
    pets.push({
      id: `${slotPet.name}-${i}`,
      name: form.petName,
      // 形态显示名（默认形态 pets.json 恒空串 → null 不显示；变体形态显示供
      // ReadySlot 形态级呈现——多形态同名 4×卡瓦重 按槽可区分，CORR-RECOG-003）。
      formName: form.formName || null,
      // 形态级精确解析（2026-09-18 修「头像串形态」）：上方已解析出 form，
      // 而全库非 leader 形态 pet_name === 家族名，故 petAvatarUrl(form.petName, form)
      // 恒等价正确；禁止再用名字级入口重猜形态（同伴 lineupCodeService.ts:156）。
      iconUrl: petAvatarUrl(form.petName, form),
      types: [form.primaryType, form.secondaryType].filter((x): x is string => Boolean(x)),
      stats: st,
      nature: slotPet.nature ?? null,
      traitName: form.trait?.name ?? null,
      bloodlineType: blood.bloodline_type,
      bloodlineElement: blood.bloodline_element,
      skills: picked.length > 0 ? picked : [TACKLE_PREVIEW],
      level: null,
      // 会话BF（P3）：队伍共鸣魔法透传（Team.magicId 队伍级；在线 armed chip 三型文案推导源）
      magicId: team.magicId,
    });
  });
  return pets;
}

/** 自加载目录版（CustomRoomPanel 一行接入用；loadPetCatalog/loadSkillCatalog 内存缓存幂等） */
export async function buildReadyPets(team: Team): Promise<ReadyPet[]> {
  const [forms, skills] = await Promise.all([loadPetCatalog(), loadSkillCatalog()]);
  const formMap = new Map<number, PetFormEntry>();
  forms.forEach((fam) => fam.forms.forEach((f) => formMap.set(f.formId, f)));
  const skillMap = new Map(skills.map((s) => [s.id, s]));
  return readyPetsFromTeam(team, forms, formMap, skillMap);
}
