/**
 * 付费模型闸口（ADR-438 D2 · 2026-12-01）。
 *
 * 助手本体恒可用（无 beta/capability 闸）；本文件只消费**付费能力**的单点判定：
 * Rust `feature_gate::feature_state`（当前恒 `free`）。付费上线时由服务端 entitlement +
 * 本地缓存 TTL 写入同一 Rust 单点，本封装与消费点无需改动。
 *
 * 失败语义：IPC 不可用 / 旧壳无该命令 ⇒ 按 `free`（付费未上线时等价零变化）。
 */
import { invoke } from '@tauri-apps/api/core';

export type FeatureId = 'local_model_advisor';
export type FeatureState = 'free' | 'locked';

/** 查询付费能力状态（`locked` ⇒ 消费点渲染「即将上线」占位）。 */
export async function getFeatureState(feature: FeatureId): Promise<FeatureState> {
  try {
    const v = await invoke<{ state: string } | string>('feature_gate_get', { featureId: feature });
    const state = typeof v === 'string' ? v : v?.state;
    return state === 'locked' ? 'locked' : 'free';
  } catch {
    return 'free';
  }
}
