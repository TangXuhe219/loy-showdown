/**
 * 准入/下载兼容层（2026-11-29，ADR-428）。
 *
 * beta 已全面放开：壳内只需要「是否放行」与「取安装包地址」，不再有申请/审批。
 * 壳内包装件统一从这里取，避免继续依赖已删除的 `@web/api/beta` 语义；
 * 后续把包装件整体删掉时，本文件一并删除。
 */
import { downloadApi, type ClientInstaller } from '@web/api/download';

export interface EntitlementState {
  allowed: boolean;
  developerMode: boolean;
  status: 'approved';
}

const ALLOWED: EntitlementState = { allowed: true, developerMode: false, status: 'approved' };

/** 恒放行（beta 退出后不再请求 entitlement）。 */
export function readEntitlement(): Promise<EntitlementState> {
  return Promise.resolve({ ...ALLOWED });
}

/** 安装包地址（转发到下载 API，登录即可）。 */
export function fetchInstaller(platform: 'windows' | 'android' = 'windows'): Promise<ClientInstaller> {
  return downloadApi.installer(platform);
}
