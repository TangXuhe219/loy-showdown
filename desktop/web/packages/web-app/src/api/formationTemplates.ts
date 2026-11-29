/**
 * 阵容模板库 API（战斗助手「敌方阵容战略画像」数据源）
 *
 * 对齐 Flutter formation_template_provider.enemyFormationMatchProvider：
 * - POST /formation-templates/match 按形态标识列表模糊匹配社区模板
 * - 请求体：{ form_uids: string[], pack_family_id: string }
 * - 响应：{ templates: [...] }，按 usage_count 降序
 *
 * 说明（Web 数据源差异）：
 * - Flutter 端 form_uids 取 pet_forms.form_uid（内容哈希，含 pokedex_no）。
 *   Web 端 pets.json 无 pokedex_no 字段，故用「pet_name|form_name|属性|六维」的
 *   SHA-256 前 16 位生成 Web 本地稳定标识（computeWebFormUid），字段口径与 Flutter
 *   computeFormUid 一致、仅缺 pokedex_no——与 Flutter 端上传模板的 uid 可能不匹配，
 *   匹配失败时 UI 显示「尚未被社区模板库收录」空态（与 Flutter 无匹配行为一致）。
 * - 鉴权：match 接口 requireAuth。本模块用独立 axios 实例 + 手动注入 token，
 *   不注册全局 401 自动刷新拦截器——避免未登录用户被强制跳转登录页（战斗助手
 *   本地分析不应被登录态阻断），请求失败仅降级为空态。
 *
 * ✅ 符合 L1-002（API 层收口）、L1-005（UI 不直接调 API）、L1-012（边界隔离）
 */

import axios from 'axios';
import { applyDesktopGate } from './desktopGate';
import { getAccessToken } from '../stores/authStore';

/** 数据包族标识（对齐 assets/seed_data/manifest.json pack_family_id，唯一真相源） */
export const PACK_FAMILY_ID = 'com.loyshowdown.official';

// ── 独立实例：不注册全局 401 刷新拦截器（避免未登录被强制跳转登录页） ──
const client = axios.create({
  baseURL: '/api',
  timeout: 15000,
  headers: { 'Content-Type': 'application/json' },
});
// 桌面壳网关接管（baseURL/adapter 回填；Web 构建下空操作）
applyDesktopGate(client);

/** 手动注入 access_token（存在时），未登录则匿名请求（服务端鉴权失败降级空态） */
function authHeaders(): Record<string, string> {
  const token = getAccessToken();
  return token ? { Authorization: `Bearer ${token}` } : {};
}

// ── 战略画像数据结构（对齐 Flutter StrategicProfile / strategic_profile JSON） ──

/** 阵容原型主类型（中文展示名 + 语义色） */
export type ArchetypeType = 'speedControl' | 'stall' | 'weather' | 'balanced';

export interface StrategicArchetype {
  type: ArchetypeType;
  subtype?: string | null;
}

export interface ThreatEntry {
  pet_name: string;
  form_name: string;
  level: 'high' | 'medium' | 'low';
  reason: string;
}

export interface RoleEntry {
  pet_name: string;
  form_name: string;
  role: 'sweeper' | 'wall' | 'support' | 'pivot';
  reason: string;
}

export interface StrategicProfile {
  version: number;
  archetype: StrategicArchetype;
  threat_priority: ThreatEntry[];
  key_roles: RoleEntry[];
  lead_tendency: Record<string, number>;
  core_strategy?: string | null;
  switch_timings?: string | null;
}

/** 单个模板记录（对齐 /formation-templates/match 响应元素） */
export interface FormationTemplate {
  formation_template_uid: string;
  form_uids: string[];
  team_snapshot: Record<string, unknown>;
  strategic_profile: StrategicProfile;
  pack_family_id: string;
  pack_version: string;
  usage_count: number;
  updated_at: string;
}

/** match 响应包装 */
/** ADR-251 D9：L1 组成级聚合的单形态配置（服务端不回传任何单条队伍快照）。 */
export interface FormationMatchForm {
  form_uid: string;
  nature_name: string;
  /** 六维个体值（0~60 内部值；与 match-pet-config 同空间）。 */
  iv_values: Record<string, number> | null;
  skill_names: string[];
  /** 支撑该配置的模板数（服务端已过滤 < 3 的形态）。 */
  sample_count: number;
}

/** ADR-251 D9：L1 聚合响应。 */
export interface FormationMatchResponse {
  /** 参与聚合的模板数。 */
  sample_count: number;
  forms: FormationMatchForm[];
}

/**
 * Web 端形态稳定标识（form_uid 的 Web 等价物）。
 *
 * 复刻 Flutter computeFormUid 的 SHA-256 前 16 位算法，输入字段口径一致
 * （form_name|pet_name|primary_type|secondary_type|六维），仅缺 pokedex_no
 * （Web 数据源无此字段）。同一形态跨数据包版本稳定。
 */
export async function computeWebFormUid(form: {
  petName: string;
  formName: string;
  primaryType: string;
  secondaryType: string | null;
  baseStats: {
    hp: number;
    attack: number;
    magicAttack: number;
    defense: number;
    magicDefense: number;
    speed: number;
  };
}): Promise<string> {
  const s = form.baseStats;
  const hashInput =
    `${form.formName ?? ''}|${form.petName ?? ''}|${form.primaryType ?? ''}|` +
    `${form.secondaryType ?? ''}|${s?.hp ?? 0}|${s?.attack ?? 0}|${s?.magicAttack ?? 0}|` +
    `${s?.defense ?? 0}|${s?.magicDefense ?? 0}|${s?.speed ?? 0}`;
  const data = new TextEncoder().encode(hashInput);
  // Web Crypto 需安全上下文（localhost/https 可用）；失败时回退简单哈希保证功能不中断
  try {
    const digest = await crypto.subtle.digest('SHA-256', data);
    return Array.from(new Uint8Array(digest))
      .map((b) => b.toString(16).padStart(2, '0'))
      .join('')
      .slice(0, 16);
  } catch {
    // 降级：djb2 变体（32 bit → 16 位 hex），仅用于极端环境兜底
    let h = 5381;
    for (let i = 0; i < hashInput.length; i++) {
      h = (h * 33) ^ hashInput.charCodeAt(i);
    }
    return (h >>> 0).toString(16).padStart(8, '0').repeat(2).slice(0, 16);
  }
}

/**
 * 按形态标识列表模糊匹配社区阵容模板。
 *
 * [formUids]：6 个形态标识（Web 端 computeWebFormUid 生成）。
 * 返回 null 表示请求失败（网络/鉴权/服务端异常），由 UI 降级显示空态。
 */
export async function matchFormation(formUids: string[]): Promise<FormationMatchResponse | null> {
  if (formUids.length === 0) return null;
  try {
    const res = await client.post<FormationMatchResponse>(
      '/formation-templates/match',
      { form_uids: formUids, pack_family_id: PACK_FAMILY_ID },
      { headers: authHeaders() },
    );
    return res.data;
  } catch {
    // 失败静默：战略画像是增强能力，不影响本地分析（对齐 Flutter ApiRetryableError/PermanentError → null）
    return null;
  }
}

/** 模板点赞 toggle 响应（对齐服务端 toggle_formation_template_like 契约） */
export interface TemplateLikeResponse {
  liked: boolean;
  like_count: number;
}

/**
 * 模板点赞 toggle（POST /formation-templates/{uid}/like，需登录；ADR-062 R5 断链接线）。
 *
 * 与 match 不同：点赞是明确的登录意图动作，调用方（广场模板卡）须先做登录门；
 * 本函数不吞异常——失败由调用方回滚乐观更新。
 */
export async function toggleFormationTemplateLike(
  templateUid: string,
): Promise<TemplateLikeResponse> {
  const res = await client.post<TemplateLikeResponse>(
    `/formation-templates/${encodeURIComponent(templateUid)}/like`,
    null,
    { headers: authHeaders() },
  );
  return res.data;
}
