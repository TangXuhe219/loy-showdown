/**
 * ADR-135 P3：训练对手（ghost）画像消费层（**用户端**）。
 *
 * 数据面：`GET /ai-battle/ghost-profile`（服务端四道闸：有分配 / 未过期 / 未拉黑 / 灰度开关；
 * **只出画像不出身份**——返回体已剥离 roleId）。客户端**零输入**：绑定由管理端完成。
 *
 * 引擎喂入口径：画像 → `EnemyModel::action_identity` **同款键空间**（`skill:{名}` / `switch` / `other`）
 * ——键不一致则引擎侧 `HabitOpponentSampler::from_profile` 的权重会全部落空（该口径为硬约束，
 * 与 `core/battle-ai/src/opponent_sampler.rs` 同步维护）。
 *
 * ✅ 符合 L1-001（数据层独立）/ L1-019（表外 id / 缺字段如实跳过并计数，不猜）
 */
import client from './client';

/** 画像条目（服务端 `profile_json` 的 `topSkills` / `topEffects` 元素）。 */
export interface GhostProfileCount {
  id: number;
  /** 出现条数（f11/f12 条目级）。 */
  rows: number;
  /** 施放次数候选（f4；DBT-PROTO-018 语义未定案——**消费权重优先取它，可解释性随债**）。 */
  usesCandidate: number;
}

/** 对手画像（服务端 `services/opponent_profile::profile_json` 形状；**不含身份**）。 */
export interface GhostProfile {
  /** 收录局数（样本量；引擎侧样本门限消费）。 */
  games: number;
  topSkills: GhostProfileCount[];
  topEffects: GhostProfileCount[];
  habit: { games: number; kinds: [number, number, number]; lowHpKinds: [number, number, number] };
  /** ADR-229：慢方决策节奏（各局「末条宣告−首条131a」中位的中位；v1 载荷不计）。 */
  timing: { games: number; medianAnnouncePaceMs: number | null };
  lastSeenAt: string;
  /** 近似/未定案声明（ADR-229 / DBT-PROTO-018）——**禁剥除**，随画像透传给训练侧。 */
  caveats: string[];
}

/** 端点响应（`assigned: false` 是**正常态**——未绑定/过期/拉黑/未开灰度，附 reason）。 */
export interface GhostProfileResponse {
  assigned: boolean;
  reason?: 'unassigned' | 'expired' | 'blocked' | 'not_in_pool' | 'feature_disabled' | 'bad_target';
  profile?: GhostProfile;
  expiresAt?: string | null;
}

/** 拉取本账号绑定的训练对手画像（未登录 / 无绑定 / 网络失败 ⇒ `assigned:false`，不抛）。 */
export async function fetchGhostProfile(): Promise<GhostProfileResponse> {
  try {
    const { data } = await client.get<GhostProfileResponse>('/ai-battle/ghost-profile');
    return data && typeof data === 'object' ? data : { assigned: false, reason: 'unassigned' };
  } catch {
    return { assigned: false, reason: 'unassigned' };
  }
}

/** 映射结果：引擎身份键计数 + 未映射技能数（表外 id——如实计数，不猜）。 */
export interface GhostIdentityCounts {
  counts: Record<string, number>;
  /** 技能 id 在图鉴表里查不到名的条目数（`skills.json` 仅收 ≥300000；表外 id 现状已知）。 */
  unmappedSkills: number;
}

/**
 * **组合入口（P3 客户端喂入）**：拉取画像 → 映射 → 生成引擎入参 JSON。
 *
 * - 未绑定 / 映射为空 / 拉取失败 ⇒ `undefined`（**不传第三参 = 普通 AI**；不降级、不自造）；
 * - `lambda` = 保真权重（默认 0.4：强底盘为主、风格为辅——ADR-135 §4-1「保真优先、强度由底盘保证」的
 *   产品旋钮，后续可由管理端分配项覆盖）；
 * - `nameOf` 由调用方注入（图鉴技能名表；缺名条目按 skip 处理——见 `profileToIdentityCounts`）。
 */
export async function loadGhostPayload(
  nameOf: (id: number) => string | null,
  lambda = 0.4,
): Promise<string | undefined> {
  const res = await fetchGhostProfile();
  if (!res.assigned || !res.profile) return undefined;
  const { counts } = profileToIdentityCounts(res.profile, nameOf);
  if (Object.keys(counts).length === 0) return undefined;
  return JSON.stringify({ counts, games: res.profile.games, lambda });
}

/**
 * 画像 → 引擎身份键计数（纯函数；`skill:{名}` / `switch` / `other`）。
 *
 * - **技能**：`topSkills` 经 `nameOf(id)`（图鉴技能名表）映射为 `skill:{名}`；查不到名 ⇒ 跳过并计数；
 *   权重取 `usesCandidate`（f4 候选），其为 0 时退用 `rows`（如实用现有量，不臆造）；
 * - **档位**：`habit.kinds = [攻击, 换人, 其他]` ⇒ 换人 / 其他**并入对应键**；
 *   攻击档**不细分到技能**（档级计数无法归因到具体技能——不猜，L1-019）；
 * - **平滑不在此处**：引擎侧 `HabitOpponentSampler` 自带 α=2 伪计数与样本门限。
 */
export function profileToIdentityCounts(
  profile: GhostProfile,
  nameOf: (id: number) => string | null,
): GhostIdentityCounts {
  const counts: Record<string, number> = {};
  let unmappedSkills = 0;
  const bump = (key: string, n: number) => {
    if (n > 0) counts[key] = (counts[key] ?? 0) + n;
  };
  for (const c of profile.topSkills ?? []) {
    const name = nameOf(c.id);
    if (!name) {
      unmappedSkills += 1;
      continue;
    }
    bump(`skill:${name}`, c.usesCandidate > 0 ? c.usesCandidate : c.rows);
  }
  const kinds = profile.habit?.kinds;
  if (Array.isArray(kinds) && kinds.length === 3) {
    bump('switch', kinds[1] ?? 0);
    bump('other', kinds[2] ?? 0);
  }
  return { counts, unmappedSkills };
}
