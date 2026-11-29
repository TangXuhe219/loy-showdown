/**
 * 客户端发布版本读取（`GET /app/latest`）——版本号 / 大小 / 下载直链的唯一读取通道。
 *
 * 2026-10-29 用户口径（ADR-231）：门户页与 Web 应用不再硬编码任何版本化下载直链。
 * 旧常量 `windows/loy-showdown-v1.0.18-setup.exe` 停了 25 天无人发现（守卫测试自
 * 1.0.26 起一直红）。需要版本信息时一律读服务端发布登记表（`app_releases`，ADR-069）：
 * 发版时登记一次，所有消费面自动一致。
 *
 * 数据源与客户端更新检查同源：服务端 `routes/server_info.rs::get_latest_app_version`。
 *
 * ✅ L1-016（版本口径单点收敛）、L1-019（禁止写死近似版本号）
 */
import client from './client';
import type { ClientPlatform } from './download';

export interface LatestAppRelease {
  platform: string;
  /** 语义版本号（如 1.0.25 / 1.0.26）。 */
  version: string;
  /** 构建号（Android versionCode / Windows 同源登记值）；未登记为 null。 */
  versionCode: number | null;
  /** CDN 下载直链（版本化文件名或稳定别名，由服务端登记决定）。 */
  downloadUrl: string;
  /** 安装包字节数；0 = 未知。 */
  sizeBytes: number;
  sha256: string;
  releaseNotes: string;
  releasedAt: string | null;
}

/** `GET /app/latest` 的原始响应（服务端保留下划线键名的历史契约）。 */
interface RawLatestAppRelease {
  platform?: string;
  version?: string | null;
  version_code?: number | null;
  download_url?: string | null;
  file_sha256?: string | null;
  file_size?: number | null;
  release_notes?: string | null;
  created_at?: string | null;
}

/**
 * 读取某平台最新登记的客户端版本；该平台从未登记过返回 null（服务端语义：
 * 「尚未登记」是正常状态，接口仍 200 + message）。
 */
export async function fetchLatestRelease(
  platform: ClientPlatform,
): Promise<LatestAppRelease | null> {
  const { data } = await client.get<RawLatestAppRelease>('/app/latest', { params: { platform } });
  if (!data?.version || !data?.download_url) return null;
  return {
    platform: data.platform ?? platform,
    version: data.version,
    versionCode: typeof data.version_code === 'number' ? data.version_code : null,
    downloadUrl: data.download_url,
    sizeBytes: typeof data.file_size === 'number' ? data.file_size : 0,
    sha256: data.file_sha256 ?? '',
    releaseNotes: data.release_notes ?? '',
    releasedAt: data.created_at ?? null,
  };
}
