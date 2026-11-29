/**
 * 洛奕盒子（Agent）只读客户端 —— ADR-426 D4 / ADR-226 契约。
 *
 * 盒子 = 独立采集端（Windows 托盘 / Android 内嵌），这里只消费它的只读面：
 * - GET /v1/box/health | sessions | snapshots | snapshot/{uid}
 * - 配对：POST /v1/pairing/request -> confirm_code -> POST /v1/pairing/exchange -> access_key
 *
 * 分工：地址/鉴权/传输/错误分类在 boxAgentCore（无第三方依赖，可单测）；
 * 本文件只把快照交给既有 parsePetBoxSnapshot（与云端同一份 PetBoxSnapshot v1 口径）。
 *
 * ✅ 符合 L1-013、L1-016（快照口径单点）、L1-019、L2-004
 */
import { parsePetBoxSnapshot, type PetBoxSnapshot } from './petBox';
import {
  BoxAgentError,
  createBoxTransport,
  type BoxHealth,
  type BoxSession,
  type BoxSnapshotSummary,
  type BoxAgentConfig,
  type FetchLike,
} from './boxAgentCore';

export * from './boxAgentCore';

/**
 * 客户端工厂：默认用全局 fetch；单测注入假实现。
 * 所有失败都收敛成 BoxAgentError（页面只认 code）。
 */
export function createBoxClient(fetchImpl?: FetchLike) {
  const transport = createBoxTransport(fetchImpl);

  return {
    health: (config: BoxAgentConfig) => transport.get<BoxHealth>(config, '/v1/box/health'),
    sessions: async (config: BoxAgentConfig) =>
      (await transport.get<{ sessions: BoxSession[] }>(config, '/v1/box/sessions')).sessions ?? [],
    summaries: async (config: BoxAgentConfig) =>
      (await transport.get<{ snapshots: BoxSnapshotSummary[] }>(config, '/v1/box/snapshots'))
        .snapshots ?? [],
    snapshot: async (config: BoxAgentConfig, uid: string) => {
      const doc = await transport.get<PetBoxSnapshot>(
        config,
        `/v1/box/snapshot/${encodeURIComponent(uid)}`,
      );
      // 复用既有校验（schema_version / pets / completeness），避免第二套口径。
      const parsed = parsePetBoxSnapshot(JSON.stringify(doc));
      if (!parsed) {
        throw new BoxAgentError('box_bad_response', '盒子返回的快照不符合 PetBoxSnapshot v1');
      }
      return parsed;
    },
    pairRequest: transport.pairRequest,
    pairExchange: transport.pairExchange,
  };
}

export type BoxClient = ReturnType<typeof createBoxClient>;

/** 默认单例（页面用）。 */
export const boxClient: BoxClient = createBoxClient();
