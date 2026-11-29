/**
 * 3v3 选秀「上次配队」复用解析（纯函数 · 可单测）。
 *
 * 记忆快照只存 familyKey/formId/配置，不存名字；复用时**一律回 data 目录重新解析**：
 * - familyKey 口径与两条选秀链路一致（`familyId || entry:${id}`，注意不是图鉴页的
 *   `chainKeyOf` 的 `chain:` 前缀——选秀服务端认的是裸 family_id）；
 * - 形态按 formId 精确匹配，命中首领形态（不可携带）时回落主形态；
 * - 解析不到的家族/形态返回 missing，由页面提示「上次配队已失效」，禁按名猜。
 *
 * ✅ 符合 L1-003（纯逻辑下沉可测）、L1-019（失效显式化，禁止近似回填）
 */
import type { PetFamily, PetFormEntry } from '../data/petCatalog';
import type { DraftTeamConfigSnapshot, DraftTeamPetSnapshot, DraftTeamSnapshot } from '../utils/draftTeamMemory';

/** 选秀链键（与 DraftBattlePage/DraftLivePage 的 chainKey 同源：裸 familyId，空值 entry:id） */
export function draftFamilyKey(family: PetFamily): string {
  return family.familyId || `entry:${family.id}`;
}

/** 按记忆的 familyKey（缺失时按 familyId）定位图鉴家族 */
export function findDraftFamily(
  families: PetFamily[],
  key: string,
  familyId?: number,
): PetFamily | undefined {
  return (
    families.find((f) => draftFamilyKey(f) === key) ??
    (familyId !== undefined ? families.find((f) => f.id === familyId) : undefined)
  );
}

function isLeaderForm(form: PetFormEntry): boolean {
  return (form.formType ?? '').includes('leader');
}

/** 形态精确匹配；缺失/首领形态 → 主形态（禁按名猜） */
export function resolveReuseForm(family: PetFamily, formId?: number): PetFormEntry {
  const hit = formId !== undefined ? family.forms.find((f) => f.formId === formId) : undefined;
  if (hit && !isLeaderForm(hit)) return hit;
  return family.mainForm;
}

/** 解析结果（missing = 快照中无法在当前目录定位的条目，页面据此提示失效） */
export interface ResolvedReuseTeam {
  /** 与快照 picks 同序（已解析的项按序保留，缺项对应 null） */
  pets: Array<{ snapshot: DraftTeamPetSnapshot; family: PetFamily } | null>;
  missing: string[];
}

/** 解析整支上次配队（顺序 = 征召/盲选顺序） */
export function resolveReuseTeam(snapshot: DraftTeamSnapshot, families: PetFamily[]): ResolvedReuseTeam {
  const missing: string[] = [];
  const pets = snapshot.picks.map((pick) => {
    const family = findDraftFamily(families, pick.familyKey, pick.familyId);
    if (!family) {
      missing.push(pick.familyKey);
      return null;
    }
    return { snapshot: pick, family };
  });
  return { pets, missing };
}

/** 单只配置快照 → 页面配置字段（formId 已经过可用性校正） */
export function reuseConfigFields(
  snapshot: DraftTeamPetSnapshot,
  family: PetFamily,
): { formId: number } & DraftTeamConfigSnapshot {
  const form = resolveReuseForm(family, snapshot.formId);
  const cfg = snapshot.config;
  return {
    formId: form.formId,
    nature: cfg.nature,
    ivs: cfg.ivs,
    bloodline: cfg.bloodline,
    ballType: cfg.ballType,
    skills: [...cfg.skills],
  };
}

/** 真人选秀的合法性判定输入（服务端同规则：已 ban / 己方已选 / 对方已选不可再选；ban 不可 ban 已出场） */
export interface DraftLiveLegalState {
  your_ban: string | null;
  opponent_ban: string | null;
  your_picks: Array<{ familyId: string }>;
  opponent_picks: Array<{ familyId: string }>;
}

/** 上次配队中的某只/某 ban 在当前征召态下是否仍可提交 */
export function isReuseFamilyLegal(
  phase: 'pick' | 'ban',
  familyKey: string,
  state: DraftLiveLegalState,
): boolean {
  const banned = new Set([state.your_ban, state.opponent_ban].filter((v): v is string => Boolean(v)));
  if (banned.has(familyKey)) return false;
  const mine = state.your_picks.map((p) => p.familyId);
  const taken = new Set([...mine, ...state.opponent_picks.map((p) => p.familyId)]);
  if (phase === 'ban') return !taken.has(familyKey);
  return !mine.includes(familyKey) && !taken.has(familyKey);
}
