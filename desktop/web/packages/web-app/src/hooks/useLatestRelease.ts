/**
 * 读取某平台最新登记的客户端版本（`GET /app/latest`）。
 *
 * 失败/未登记一律回退 null —— 版本号是「展示增强」，不得阻塞申请/下载主流程
 * （真实下载地址仍由 `/beta/installer` 按资格下发）。
 *
 * ✅ L1-005（UI 经 store/API 层取数，不直连 IO）
 */
import { useEffect, useState } from 'react';
import { fetchLatestRelease, type LatestAppRelease } from '../api/appRelease';
import type { ClientPlatform } from '../api/download';

export function useLatestRelease(platform: ClientPlatform): {
  release: LatestAppRelease | null;
  loading: boolean;
} {
  const [release, setRelease] = useState<LatestAppRelease | null>(null);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    let alive = true;
    setLoading(true);
    void fetchLatestRelease(platform)
      .then((r) => {
        if (alive) setRelease(r);
      })
      .catch(() => {
        if (alive) setRelease(null);
      })
      .finally(() => {
        if (alive) setLoading(false);
      });
    return () => {
      alive = false;
    };
  }, [platform]);

  return { release, loading };
}
