/**
 * useBattleWasmReady — battle-core WASM 就绪订阅（渲染态响应式）。
 *
 * 背景（2026-11-28「传动模拟不可用：当前构建缺少引擎导出」实机误报）：
 * 传动模拟（配队内嵌卡 / 工具页）只做同步读 `battleTransmissionSimulate`，
 * 但这两处此前**从不**触发 battle-core 通道初始化——配队页只经 `teamAdvisor`
 * 加载过同一份产物（`damage-core` 与 `battle-core` 为同一 wasm 的两个文件名，
 * `loader.ts` 别名归一），而 `battleCore.ts` 的就绪标志独立，于是恒返回 null。
 * 即便实例后来就绪，消费方的 `useMemo` 依赖不含就绪信号也不会重算。
 *
 * 本 hook：挂载即触发 `ensureBattleWasm()`（**轻量**口径——只载模块实例，不预挂
 * 对手价值网 / 军师网 / 先验包；那些是进对局的资源），就绪后置 true 驱动消费方重算。
 *
 * ✅ 符合 L1-009（不在渲染入口创建大对象；只读场景不拉无关大资源）、
 *    L1-019（失败返回 false 由页面显式降级）
 */
import { useEffect, useState } from 'react';
import { ensureBattleWasm, isBattleWasmReady } from '../wasm/battleCore';

export function useBattleWasmReady(): boolean {
  // 惰性初值：damage-core 通道已加载同一份产物时，同步即可读（不闪一帧「加载中」）
  const [ready, setReady] = useState(isBattleWasmReady);

  useEffect(() => {
    if (ready) return;
    let cancelled = false;
    void ensureBattleWasm().then((ok) => {
      if (ok && !cancelled) setReady(true);
    });
    return () => {
      cancelled = true;
    };
  }, [ready]);

  return ready;
}
