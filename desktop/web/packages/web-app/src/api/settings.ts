/**
 * 用户设置 API
 *
 * 对齐 battle_server settings_routes.dart：
 * - GET /settings/privacy — 查询排行榜隐私设置（需登录）
 * - PUT /settings/privacy — 更新排行榜隐私设置（hide_leaderboard）
 * - GET /settings/privacy-consent — 查询隐私政策同意状态（ADR-027）
 * - PUT /settings/privacy-consent — 同意 / 撤回隐私政策（ADR-027）
 *
 * ✅ 符合 L1-002（API 层收口）
 * ✅ 符合 L1-005（UI 不直接调用 API）
 */
import client from './client';

export interface PrivacyConsentResponse {
  consented: boolean;
  consented_at: string | null;
  /**
   * ADR-568：账号级「已同意的政策版本」（旧服务端不回此字段 = undefined）。
   * 客户端据此判定重同意门；undefined 时回退本地缓存口径（不恶化旧行为）。
   */
  policy_version?: string | null;
}

export const settingsApi = {
  /** 查询排行榜隐私设置（需登录） */
  getPrivacy: async (): Promise<{ hide_leaderboard: boolean }> => {
    const { data } = await client.get('/settings/privacy');
    return data;
  },

  /** 更新排行榜隐私设置（hide_leaderboard） */
  updatePrivacy: async (hideLeaderboard: boolean): Promise<{ hide_leaderboard: boolean }> => {
    const { data } = await client.put('/settings/privacy', { hide_leaderboard: hideLeaderboard });
    return data;
  },

  /** 查询隐私政策同意状态（ADR-027；需登录） */
  getPrivacyConsent: async (): Promise<PrivacyConsentResponse> => {
    const { data } = await client.get('/settings/privacy-consent');
    return data;
  },

  /**
   * 同意 / 撤回隐私政策（ADR-027 + ADR-568；false=撤回，服务端置空同意时间与版本）。
   * `policyVersion`：同意时传当前政策版本（账号级落库，换端不再重复弹门）；
   * 撤回时忽略。旧服务端不识别该字段（忽略多余键），无副作用。
   */
  updatePrivacyConsent: async (
    consented: boolean,
    policyVersion?: string,
  ): Promise<PrivacyConsentResponse> => {
    const { data } = await client.put('/settings/privacy-consent', {
      consented,
      ...(policyVersion ? { policy_version: policyVersion } : {}),
    });
    return data;
  },

  /** 查询云同步阵容训练贡献开关（ADR-089 opt-out；需登录） */
  getDataTraining: async (): Promise<{ opt_out: boolean }> => {
    const { data } = await client.get('/settings/data-training');
    return data;
  },

  /**
   * 更新云同步阵容训练贡献开关（ADR-089）。
   * opt_out=true → 此后训练导出排除该账号的云同步队伍（已训模型不回滚）；
   * opt_out=false → 恢复默认（允许匿名训练导出）。
   */
  updateDataTraining: async (optOut: boolean): Promise<{ opt_out: boolean }> => {
    const { data } = await client.put('/settings/data-training', { opt_out: optOut });
    return data;
  },

  /** ADR-493 D6：查询「上传对局总结帮助改进 AI」开关（opt-in，默认关；需登录） */
  getBattleSummaryUpload: async (): Promise<{ opt_in: boolean }> => {
    const { data } = await client.get('/settings/battle-summary-upload');
    return data;
  },

  /** ADR-493 D6：更新「上传对局总结帮助改进 AI」开关（opt-in；需登录） */
  updateBattleSummaryUpload: async (optIn: boolean): Promise<{ opt_in: boolean }> => {
    const { data } = await client.put('/settings/battle-summary-upload', { opt_in: optIn });
    return data;
  },

  // ── 用户 UI 偏好（2026-10-25 公式 v2 · 批3.5：计算器档位三端同步）──

  /** 查询 UI 偏好 JSON（懒创建默认空对象；需登录） */
  getUiPreferences: async (): Promise<{ preferences: Record<string, unknown>; updated_at: string }> => {
    const { data } = await client.get('/settings/preferences');
    return data;
  },

  /** 全量替换 UI 偏好 JSON（PUT 即最新；离线合并由客户端按本地时间戳 LWW） */
  putUiPreferences: async (preferences: Record<string, unknown>): Promise<{ preferences: Record<string, unknown>; updated_at: string }> => {
    const { data } = await client.put('/settings/preferences', { preferences });
    return data;
  },

  /**
   * 合并式更新 UI 偏好（ADR-386 D3）：只覆盖 body 给出的键，其余键保留。
   * 新增偏好键一律走本方法；PUT 全量替换仅保留给旧客户端（单键 PUT 会清掉其他键）。
   */
  patchUiPreferences: async (preferences: Record<string, unknown>): Promise<{ preferences: Record<string, unknown>; updated_at: string }> => {
    const { data } = await client.patch('/settings/preferences', { preferences });
    return data;
  },

  // ── 编辑提示「不再提示」账号级标记（2026-11-21 · RM-UI-011）──
  // 与 /settings/preferences 分端点：后者 PUT 是全量替换（单键写入会清掉其他键），
  // 本端点 PUT 为**合并补丁**，只覆盖给出的键，新增提示键零迁移。

  /** 查询账号级「不再提示」标记：扁平布尔对象，缺键 = 未勾选过（需登录） */
  getUiHints: async (): Promise<Record<string, boolean>> => {
    const { data } = await client.get('/settings/ui-hints');
    return data;
  },

  /** 合并式更新「不再提示」标记（只覆盖 patch 给出的键；需登录） */
  putUiHints: async (patch: Record<string, boolean>): Promise<Record<string, boolean>> => {
    const { data } = await client.put('/settings/ui-hints', patch);
    return data;
  },
};
