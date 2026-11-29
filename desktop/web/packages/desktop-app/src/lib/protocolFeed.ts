/**
 * 悬浮助手 · 协议真值馈送订阅（线 B2-5 前端生产者，2026-09-20 落地）。
 *
 * 规范依据：悬浮助手_线B2_Windows_live取流适配_实施规范_20260918.md §B2-5。
 * 原 PENDING 前提「B1 接缝模块不存在」已被 B1 落地推翻（[assistantProtocolSeam](file:///d:/VScodeWorkspace/loy_showdown/desktop/web/packages/desktop-app/src/lib/assistantProtocolSeam.ts)
 * 实存）⇒ 本模块解封。依赖方向恒为 **B2 → B1**：本模块只做 Tauri 事件订阅 + 一行接线
 * `applyProtocolFeed(payload)`，**零消费逻辑**（白名单解析 / 会话清空 / 状态读面全在 B1 接缝）。
 *
 * 订阅生命周期 = 前端模块生命周期：main.tsx 播种门完成后经 assistantBackgroundBoot 常驻
 * 挂载，进程生命周期内不退订；与流量采集句柄生命周期（Rust 进程级，§B2-4）分属两侧，勿混谈。
 * degraded 状态暴露 = 接缝 `getProtocolSnapshot().status / degradedReason`（不另设读面）。
 *
 * 本模块不经 wasm，无 vite shim 影响。
 */
import { listen, type UnlistenFn } from '@tauri-apps/api/event';
import { applyProtocolFeed, type ProtocolFeedPayload } from './assistantProtocolSeam';

/** 协议真值馈送事件名（与 Rust 侧 `assistant_protocol_capture::EVENT_PROTOCOL_FEED` 契约同源，禁改）。 */
export const EVENT_PROTOCOL_FEED = 'assistant://protocol-feed';

let started = false;
let unlisten: Promise<UnlistenFn> | null = null;

/**
 * 常驻订阅协议真值馈送（幂等；返回退订函数的 Promise，常驻语义下调用方一般不退订）。
 * 载荷直通 `applyProtocolFeed`：`tWallUsec` 为 null（status 类事件无协议帧）时由接缝的
 * `typeof !== 'number'` 防御分支忽略；`null` 白名单 = 维持上一局名单（接缝既定语义）。
 */
export function startProtocolFeedListener(): Promise<UnlistenFn> | null {
  if (started) return unlisten;
  started = true;
  unlisten = listen<ProtocolFeedPayload>(EVENT_PROTOCOL_FEED, (event) => {
    if (!event.payload) return;
    applyProtocolFeed(event.payload);
  });
  return unlisten;
}
