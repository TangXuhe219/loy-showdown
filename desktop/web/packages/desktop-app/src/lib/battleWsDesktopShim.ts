/**
 * battleWs 桌面适配层（W4 · 在线对战域，相位2，2026-09-08）
 *
 * 为什么存在：web 版 battleWs.wsBaseUrl() 返回 VITE_WS_URL 或页面同源——浏览器部署下
 * 同源即可达服务端（vite/nginx 反代）。桌面网关（W3 gatewayConfig）是运行时可配置的
 * 外部服务器，axios 流量已由 offlineApiGate 改写放行，但 WS 不走 axios：同源回退在桌面
 * 必指向壳自身（dev=vite origin、打包=tauri 协议），对局 / 在线通道连接必败，在线对战
 * 链路就此断——本适配是链路挂载的硬依赖，非可选优化。
 *
 * 做法：经 vite resolveId 重定向（vite.config.ts `desktop-battle-ws-shim` 插件）把桌面
 * 构建内所有对 web-app `data/battleWs` 的导入（含 web-app 内部相对导入）落到本文件：
 * `export *` 透传全部类型与连接函数，仅本地覆写 wsBaseUrl()——已配置网关时按其协议
 * 推导（http→ws / https→wss），未配置时退回 web 同源逻辑（离线契约不变，连接失败由
 * 组件既有重连/错误分支消化）。
 *
 * 本文件 import 的 `@web/data/battleWs` 由插件 importer 排除规则放行到真实模块，
 * 不构成自指重定向。
 *
 * W21（2026-09-09）打包态修复：`export *` 透传的 connectBattleWs / connectBattleWsWithReconnect
 * 内部调用的是真实模块词法作用域里的 wsBaseUrl()，下方同名导出覆盖不到——打包态房间 WS
 * 落进同源回退（tauri.localhost）必败（W21 实测 ERR_CONNECTION_REFUSED×N；dev 被 vite 代理
 * 掩盖故 W4 双开冒烟未暴露）。现经真实模块的 setWsBaseUrlOverride 钩子把网关推导注册进去，
 * 内部调用点与直接导入 wsBaseUrl() 的调用方（OnlineChannel）统一走网关；同名导出保留兼容。
 */
import { getConfiguredServerUrl } from './gatewayConfig';
import { setWsBaseUrlOverride } from '@web/data/battleWs';

export * from '@web/data/battleWs';

/** WS 服务地址（已配置网关 → 基地址推导；未配置 → VITE_WS_URL / 同源兜底，对齐 web 版） */
export function wsBaseUrl(): string {
  const server = getConfiguredServerUrl();
  if (server) {
    // 去尾斜杠 + http→ws / https→wss（服务端 /ws 与 /rooms/{id}/ws 挂根路径）
    return server.replace(/\/+$/, '').replace(/^http/i, 'ws');
  }
  const fromEnv = import.meta.env.VITE_WS_URL as string | undefined;
  if (fromEnv) return fromEnv.replace(/\/$/, '');
  return `${window.location.protocol === 'https:' ? 'wss' : 'ws'}://${window.location.host}`;
}

// W21：注册进真实模块（connect* 内部调用经钩子走网关推导；web 构建不含本文件恒不注册）
setWsBaseUrlOverride(wsBaseUrl);
