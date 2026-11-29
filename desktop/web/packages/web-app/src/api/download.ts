/**
 * 客户端下载 API（2026-11-29：原 beta 申请接口收敛为单一「取安装包地址」）。
 *
 * 服务端：`GET /download/installer?platform=windows|android`（登录即可，无资格校验）。
 * 旧路径 `/beta/installer` 保留同名同义（兼容已安装客户端），新代码只用本文件。
 *
 * ✅ L1-002（API 层收口）、L1-005（UI 不直接调 API）
 */
import client from './client';

/** 客户端运行端（下载口径；不含 `both`）。 */
export type ClientPlatform = 'windows' | 'android';

export interface ClientInstaller {
  platform: ClientPlatform | string;
  /** false = 服务端按运营总闸暂停该端分发（如 Android 安装包未提供）；此时 `url` 为 null。 */
  available?: boolean;
  /** 不可用原因码：`not_provided`（运营关闭/安装包未提供）；可用时为 null。 */
  reason?: string | null;
  url: string | null;
  /** true = 稳定别名（内容随发版变化）；false = 版本化直链；不可用时为 null。 */
  stableAlias: boolean | null;
  /** URL 来源：config（平台环境变量）/ release（app_releases 最新登记行）；不可用时为 null。 */
  urlSource: 'config' | 'release' | null;
  /** 登记表里的版本元数据（该平台未登记 / 未提供时为 null）——页面据此显示，不写死版本号。 */
  version: string | null;
  versionCode: number | null;
  size: number | null;
  sha256: string | null;
  releasedAt: string | null;
}

export const downloadApi = {
  /** 安装包下载地址（登录即可；响应带版本 / 大小 / SHA）。 */
  installer: async (platform: ClientPlatform = 'windows'): Promise<ClientInstaller> => {
    const { data } = await client.get('/download/installer', { params: { platform } });
    return data;
  },
};
