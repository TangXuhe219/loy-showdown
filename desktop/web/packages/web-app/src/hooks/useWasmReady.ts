/**
 * useWasmReady — damage-core WASM 就绪订阅（渲染态响应式）。
 *
 * 背景（2026-09-28 特性速度加成失效修复）：traitSpeedBonusPreview 等轻量查询
 * 走 getCachedWasmModule 同步读缓存，未就绪时静默返空（按无加成展示）；若
 * 消费方的 useMemo 依赖不含就绪信号，wasm 加载完成后不会重算，页面将一直
 * 按无加成渲染（速度排行「含特性加成」失效的根因之一）。
 *
 * 本 hook 在未就绪时触发 initWasm（幂等：与 App 启动预热共享同一加载过程，
 * 加载中调用会等同一 Promise），就绪后置 true 驱动消费方 useMemo 重算。
 *
 * ✅ 符合 L1-009（不在渲染入口创建大对象/触发重复加载）、L2-007（读订阅）
 */
import { useEffect, useState } from 'react';
import { initWasm, isWasmReady } from '../wasm/damageCore';

export function useWasmReady(): boolean {
  const [ready, setReady] = useState(isWasmReady);

  useEffect(() => {
    if (ready) return;
    let cancelled = false;
    void initWasm().then((ok) => {
      if (ok && !cancelled) setReady(true);
    });
    return () => {
      cancelled = true;
    };
  }, [ready]);

  return ready;
}
