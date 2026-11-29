/**
 * 桌面端服务端地址（2026-10-28 用户口径：在线功能不需要用户配置服务器）
 *
 * 口径变更：
 * - 此前是「可配置网关」（设置页填地址/应用/测试/断开），localStorage + gateway.json 双存；
 * - 现在**只有固定生产地址**：在线对战 / 消息社交 / 样本上传 / 模板热更 / 授权查询全部打这里，
 *   用户既不需要知道、也不应该能改（改错只会让在线功能整体不可用，且是 SSRF 面）。
 * - 连通性不再由用户手动「测试连接」，改为[serverHealth]自动检测 + 失败时按具体原因上报。
 *
 * 保留的读取 API 与旧实现同签名，避免 8 个消费方（offlineApiGate / 登录 / 模板热更 /
 * 样本上传 / WS / seed 热更）无谓改动；写入类 API 已删除（不再有可写配置）。
 *
 * ✅ L1-016（地址单点收敛）/ L1-019（不保留「可配置」这种假自由度）
 */
import { safeRemoveItem } from '@web/utils/safeStorage';

/** 生产服务端基地址（唯一真相源；Web 走同源 /api，Android 走 ServerConfig 常量）。 */
export const PRODUCTION_SERVER_URL = 'https://loyshowdown.com';

/** API 基地址（= 基地址 + /api，与 Web 端 api 层 baseURL 同义）。 */
export const PRODUCTION_API_BASE = `${PRODUCTION_SERVER_URL}/api`;

/** 旧版用户配置键（只用于清理，不再读取）。 */
const LEGACY_GATEWAY_KEY = 'loy_desktop_gateway_server_url';
const LEGACY_SEEDED_KEY = 'loy_desktop_gateway_default_seeded';

/**
 * 当前服务端基地址（恒为生产地址）。
 *
 * 保留 `string | null` 返回类型：历史上「未配置 = 离线契约」，消费方都带 null 分支；
 * 现在永不返回 null，离线诉求交给[serverHealth]的错误上报，不再有「用户主动断开」。
 */
export function getConfiguredServerUrl(): string | null {
  return PRODUCTION_SERVER_URL;
}

/** 是否已配置（恒 true；保留给登录链路的历史判定）。 */
export function isGatewayConfigured(): boolean {
  return true;
}

/** API 基地址 = 基地址 + /api（入参缺省用固定生产地址）。 */
export function getGatewayApiBase(serverUrl?: string): string | null {
  const base = (serverUrl ?? PRODUCTION_SERVER_URL).replace(/\/+$/, '');
  return base ? `${base}/api` : null;
}

/**
 * 订阅「配置变更」。
 *
 * 地址已固定 ⇒ 不存在运行期变更，本函数保留为空实现（返回退订函数），
 * 让 offlineApiGate / LoginBadge 不必为「不再有变更」重写订阅逻辑。
 */
export function subscribeGatewayChanges(_listener: (serverUrl: string | null) => void): () => void {
  return () => {
    /* no-op：地址不再可变 */
  };
}

/** 清理旧版本遗留的本机配置（localStorage 与 gateway.json 都不再被读取）。 */
export function clearLegacyGatewayConfig(): void {
  safeRemoveItem(LEGACY_GATEWAY_KEY);
  safeRemoveItem(LEGACY_SEEDED_KEY);
}
