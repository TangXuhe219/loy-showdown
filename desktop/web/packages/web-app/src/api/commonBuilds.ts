/**
 * 批量常见配置 API（实战模式对位分析，2026-09-10）
 *
 * 对齐 Rust battle-server `POST /formation-templates/common-builds`（本仓 2026-09-10 新增）：
 * - 一次请求返回**一批形态**的常见配置，客户端本地建索引后在「家族 × 精灵 × 形态」
 *   三层循环里 O(1) 查表（按形态逐个请求会产生数百次往返）；
 * - 降级链（服务端两级）：`share`（阵容广场快照聚合，**整组众数**）→ `template`
 *   （通用模板兜底规则，值必有，来源 = Rust battle-core 单一真相源）。
 *
 * 契约要点：
 * - `nature`：引擎枚举名（`hp`/`attack`/`magic_attack`/`defense`/`magic_defense`/`speed`），
 *   解析失败或 template 之外的情形为双 null = 中性；
 * - `ivs`：0-60 精确值（share = 快照真实值；template = 3 项 60）；
 * - `skill_names`：share = 众数组技能（≤4）、template = 空（调用方退回技能池）；
 * - `trait_name`：快照无该字段 → 恒 null（调用方回退 `form.trait.name`）。
 *
 * 鉴权：服务端置于保护段（需 JWT）。本模块用独立 axios 实例 + 手动注入 token，
 * 不注册全局 401 自动刷新拦截器——未登录直接降级为 null（实战模式回退理想口径），
 * 与 `formationTemplates.ts` 同策略（避免未登录用户被强制跳转登录页）。
 *
 * ✅ 符合 L1-002（API 层收口）、L1-005（UI 不直接调 API）、L1-012（边界隔离）
 */

import axios from 'axios';
import { applyDesktopGate } from './desktopGate';
import { getAccessToken } from '../stores/authStore';
import { PACK_FAMILY_ID } from './formationTemplates';

/** 独立实例：不注册全局 401 刷新拦截器（未登录降级 null，不跳登录页） */
const client = axios.create({
  baseURL: '/api',
  timeout: 20000,
  headers: { 'Content-Type': 'application/json' },
});
// 桌面壳网关接管（baseURL/adapter 回填；Web 构建下空操作）
applyDesktopGate(client);

/** 手动注入 access_token（存在时），未登录则匿名请求（服务端 401 → 降级 null） */
function authHeaders(): Record<string, string> {
  const token = getAccessToken();
  return token ? { Authorization: `Bearer ${token}` } : {};
}

/** 六维种族值（模板兜底规则输入，不接收规则结果值）。 */
export interface CommonBuildBaseStats {
  hp: number;
  attack: number;
  magic_attack: number;
  defense: number;
  magic_defense: number;
  speed: number;
}

/** 单个待查询形态。 */
export interface CommonBuildFormInput {
  pet_form_uid: string;
  base_stats: CommonBuildBaseStats;
}

/** 六维个体值（0-60）。 */
export interface CommonBuildIvs {
  hp: number;
  attack: number;
  magic_attack: number;
  defense: number;
  magic_defense: number;
  speed: number;
}

/** 性格修正（引擎枚举名；双 null = 中性）。 */
export interface CommonBuildNature {
  increased: string | null;
  decreased: string | null;
}

/** 命中来源：share（广场快照聚合） / template（通用模板兜底）。 */
export type CommonBuildSource = 'share' | 'template';

/** 单形态常见配置（服务端返回元素，顺序与请求 forms 一一对应）。 */
export interface CommonBuildConfig {
  pet_form_uid: string;
  source: CommonBuildSource;
  /** 原始性格名（share 源独有；template 源为 null） */
  nature_name: string | null;
  nature: CommonBuildNature;
  ivs: CommonBuildIvs;
  skill_names: string[];
  trait_name: string | null;
  bloodline_type: string | null;
  bloodline_element: string | null;
  /** 众数组样本数（template 源为 0） */
  usage_count: number;
}

interface CommonBuildsResponse {
  configs: CommonBuildConfig[];
}

/**
 * 批量拉取常见配置。
 *
 * [forms]：待查询形态（含六维种族值，供服务端模板兜底）。
 * [timeRange]：`7d` / `30d`（服务端仅区分 7d 与其它；其它一律 30 天）。
 * 返回 null 表示请求失败 / 未登录（调用方回退理想口径，不阻断对位分析展示）。
 */
export async function fetchCommonBuilds(
  forms: CommonBuildFormInput[],
  timeRange: '7d' | '30d' = '30d',
): Promise<CommonBuildConfig[] | null> {
  if (forms.length === 0) return null;
  try {
    const res = await client.post<CommonBuildsResponse>(
      '/formation-templates/common-builds',
      { pack_family_id: PACK_FAMILY_ID, time_range: timeRange, forms },
      { headers: authHeaders() },
    );
    return res.data?.configs ?? null;
  } catch {
    // 失败静默：常见配置是增强能力，失败时调用方保持理想口径（不抛错、不弹窗）
    return null;
  }
}
