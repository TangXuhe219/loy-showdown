/**
 * 3v3 选秀「上次配队」记忆（用户 2026-10-26 拍板：一键代入上次配队，方便反复测试同一队）。
 *
 * 记忆内容 = 一次**完整成型**的我方选秀配队（family 链 + 配置 + ban + 共鸣魔法），
 * 同时服务两条 3v3 链路：
 * - PvE 选秀挑战（/draft）：一次填入盲选 3 + ban，生成后自动带出配装；
 * - 真人/房间选秀（/draft-live）：按征召阶段逐轮沿用选人/ban，配装段一次代入。
 *
 * 身份口径（CORR-RECOG 系教训）：只记 **familyKey + formId**，不记名字/头像；
 * 复用时代 data 目录重新解析（数据版本变动时按「失效」处理，禁止按名猜）。
 * familyKey 与 Web `chainKeyOf`（`familyId || entry:${id}`）同源。
 *
 * 存储：localStorage（跨会话）。解析失败 / 版本不符 / 队伍不完整一律视为无记忆，
 * 不阻断选秀流程（L1-019：不给下游留下「看起来能用」的脏快照）。
 *
 * ✅ 符合 L1-008（存储键集中单点）、L1-019（无静默近似）
 */
import type { SlotIvs } from '../data/teamStore';
import { canonicalSkillGameId } from '../data/skillNameFixes';

const DRAFT_TEAM_MEMORY_KEY = 'loy.draft_last_team_v1';

/** 单只配装快照（与 DraftPetConfig 字段同义，存储层独立定义避免跨层依赖 UI 组件） */
export interface DraftTeamConfigSnapshot {
  nature: string | null;
  ivs?: SlotIvs;
  bloodline: string | null;
  ballType: string | null;
  skills: number[];
}

/** 单只选秀快照（family/form 均可选，复用端自行按目录校验） */
export interface DraftTeamPetSnapshot {
  /** 家族链键（`familyId` 优先，空值退化 `entry:${id}`） */
  familyKey: string;
  /** 图鉴家族 id（PvE 反查加速；缺失时按 familyKey 查） */
  familyId?: number;
  /** 形态 id（pet_forms.id；缺失 = 主形态） */
  formId?: number;
  config: DraftTeamConfigSnapshot;
}

/** 上次成型配队快照 */
export interface DraftTeamSnapshot {
  version: 1;
  updatedAt: number;
  /** 我方 3 只（按征召顺序；PvE 按盲选槽顺序） */
  picks: DraftTeamPetSnapshot[];
  /** 上次的 ban（家族级；null = 未记录） */
  ban: { familyKey: string; familyId?: number } | null;
  /** 队伍共鸣魔法（道具 item_id；null = 不携带） */
  magicId: number | null;
}

function isRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}

function isIvs(v: unknown): v is SlotIvs {
  if (v === undefined) return true;
  if (!isRecord(v)) return false;
  return Object.values(v).every((n) => typeof n === 'number' && Number.isFinite(n));
}

function isConfigSnapshot(v: unknown): v is DraftTeamConfigSnapshot {
  if (!isRecord(v)) return false;
  if (v.nature !== null && typeof v.nature !== 'string') return false;
  if (v.bloodline !== null && typeof v.bloodline !== 'string') return false;
  if (v.ballType !== null && typeof v.ballType !== 'string') return false;
  if (!Array.isArray(v.skills) || !v.skills.every((id) => typeof id === 'number')) return false;
  return isIvs(v.ivs);
}

function isPetSnapshot(v: unknown): v is DraftTeamPetSnapshot {
  if (!isRecord(v)) return false;
  if (typeof v.familyKey !== 'string' || v.familyKey.length === 0) return false;
  if (v.familyId !== undefined && typeof v.familyId !== 'number') return false;
  if (v.formId !== undefined && typeof v.formId !== 'number') return false;
  return isConfigSnapshot(v.config);
}

/**
 * 解析记忆原文（纯函数，单测入口）：任何结构不符 → null。
 * 额外约束：恰好 3 只且链唯一（同链重复 = 脏快照，复用会直接失败）。
 */
export function parseDraftTeamMemory(raw: string | null): DraftTeamSnapshot | null {
  if (!raw) return null;
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return null;
  }
  if (!isRecord(parsed) || parsed.version !== 1) return null;
  const picks = parsed.picks;
  if (!Array.isArray(picks) || picks.length !== 3 || !picks.every(isPetSnapshot)) return null;
  const keys = new Set(picks.map((p) => p.familyKey));
  if (keys.size !== picks.length) return null;

  let ban: DraftTeamSnapshot['ban'] = null;
  if (parsed.ban !== null && parsed.ban !== undefined) {
    if (!isRecord(parsed.ban)) return null;
    if (typeof parsed.ban.familyKey !== 'string' || parsed.ban.familyKey.length === 0) return null;
    if (parsed.ban.familyId !== undefined && typeof parsed.ban.familyId !== 'number') return null;
    ban = {
      familyKey: parsed.ban.familyKey,
      ...(typeof parsed.ban.familyId === 'number' ? { familyId: parsed.ban.familyId } : {}),
    };
  }

  const magicId = parsed.magicId;
  if (magicId !== null && typeof magicId !== 'number') return null;

  // 技能 id 收敛协议 id（2026-12-25：技能目录已按协议 id 归一，旧记忆里的 7999xxx 同步映射）
  const picksNormalized = picks.map((p) => ({
    ...p,
    config: {
      ...p.config,
      skills: p.config.skills.map((id) => canonicalSkillGameId(id)).filter((id) => id > 0),
    },
  }));
  return {
    version: 1,
    updatedAt: typeof parsed.updatedAt === 'number' ? parsed.updatedAt : 0,
    picks: picksNormalized,
    ban,
    magicId,
  };
}

/** 读取上次成型配队（无记录 / 存储不可用 / 结构不符 → null） */
export function loadDraftTeamMemory(): DraftTeamSnapshot | null {
  try {
    return parseDraftTeamMemory(localStorage.getItem(DRAFT_TEAM_MEMORY_KEY));
  } catch {
    return null;
  }
}

/** 写入上次成型配队（存储不可用静默：仅失去复用便利，不阻断选秀） */
export function saveDraftTeamMemory(snapshot: DraftTeamSnapshot): void {
  try {
    localStorage.setItem(DRAFT_TEAM_MEMORY_KEY, JSON.stringify(snapshot));
  } catch {
    // 隐私模式等存储不可用：忽略
  }
}

/** 清除记忆（调试/数据失效时用） */
export function clearDraftTeamMemory(): void {
  try {
    localStorage.removeItem(DRAFT_TEAM_MEMORY_KEY);
  } catch {
    // 忽略
  }
}
