/**
 * 对局统计口径元数据（2026-08-25 新增，批次 4 遗留补全）
 *
 * 为对局落盘/上传回填真实数据源：
 * - pack_id / pack_version：读 /data/manifest.json（seedDataSource.loadManifest），
 *   替代此前 buildStatsEntry/buildTurnsUpload 硬编码的 'com.loy' / 'web'
 * - season_id：调 /analytics/seasons（analyticsApi.listSeasons），取 is_active 的当前赛季
 *   （回退首个赛季）；未登录/失败返回 ''（离线对局默认，对齐 Flutter battles.season_id）
 *
 * 缓存策略：成功结果会话级缓存；失败不缓存（下次对局重试）。
 *
 * ✅ 符合 L1-001（数据层独立）、L1-013（网络 IO 收敛 API 层）
 */
import { seedDataSource } from './seedDataSource';
import { analyticsApi } from '../api/analytics';

/** 对局元数据包（pack + season 一次取齐，供落盘/上传共用） */
export interface BattleMetaBundle {
  packId: string;
  /** 数据包版本字符串（如 '2.0.32'；turns 上传需 parseInt 转数字） */
  packVersion: string;
  seasonId: string;
}

let packCache: Pick<BattleMetaBundle, 'packId' | 'packVersion'> | null = null;
let seasonCache: string | null | undefined; // undefined=未请求 / null=无活跃赛季

/** 读取数据包元数据（manifest 缺失时回退既有 Web 默认值） */
async function loadPackMeta(): Promise<Pick<BattleMetaBundle, 'packId' | 'packVersion'>> {
  if (packCache) return packCache;
  const manifest = await seedDataSource.loadManifest().catch(() => null);
  packCache = {
    packId: manifest?.pack_id ?? 'loy_showdown_v1',
    packVersion: manifest?.pack_version ?? '',
  };
  return packCache;
}

/** 取当前赛季 ID（is_active 优先，回退首个；失败返回 '' 且不缓存） */
async function loadSeasonId(): Promise<string> {
  if (seasonCache !== undefined) return seasonCache ?? '';
  try {
    const seasons = await analyticsApi.listSeasons();
    const active = seasons.find((s) => s.is_active) ?? seasons[0];
    seasonCache = active ? String(active.id) : null;
  } catch {
    return ''; // 未登录/网络失败：本次不缓存，下次对局重试
  }
  return seasonCache ?? '';
}

/** 获取对局统计口径元数据（pack + season 并行取齐） */
export async function getBattleMeta(): Promise<BattleMetaBundle> {
  const [pack, seasonId] = await Promise.all([loadPackMeta(), loadSeasonId()]);
  return { packId: pack.packId, packVersion: pack.packVersion, seasonId };
}

/** 清除缓存（登出/数据版本变更后调用） */
export function clearBattleMetaCache(): void {
  packCache = null;
  seasonCache = undefined;
}
