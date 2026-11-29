/**
 * WASM 模块加载器
 *
 * 按需加载 Rust Core 编译的 WASM 模块（wasm-bindgen --target web 产物）。
 * 遵循 L1-009：不在渲染入口创建大对象，仅在进入对应功能页时加载。
 *
 * 产物约定（core/wasm/build.ps1 生成）：
 * - public/wasm/{module}.js      ← wasm-bindgen web target JS 胶水
 * - public/wasm/{module}_bg.wasm ← 编译产物
 * web target 的 default 导出为 init 函数：无参调用时用 import.meta.url
 * 定位同目录 _bg.wasm 并 fetch + instantiateStreaming，返回模块导出对象。
 *
 * ✅ 符合 L1-009（不在渲染入口创建 Controller/Stream/Future/大对象）
 * ✅ 符合 L1-012（FFI/WASM 边界显式隔离）
 * ✅ 符合 L1-015（WASM 边界避免频繁 Rust↔JS 大对象传递）
 */

// ── WASM 模块类型 ──
export type WasmModule = 'damage-core' | 'battle-core' | 'battle-ai';

// ── 加载状态 ──
export type LoadState = 'idle' | 'loading' | 'ready' | 'error';

// ── 加载回调 ──
export interface LoadCallbacks {
  onProgress?: (percent: number) => void;
  onError?: (error: Error) => void;
}

// ── 模块导出缓存（wasm-bindgen web target 的 default() 返回导出对象） ──
const instances = new Map<WasmModule, Record<string, unknown>>();
const states = new Map<WasmModule, LoadState>();

/**
 * 产物别名（ADR-215 D2）：`battle-core.*` 与 `damage-core.*` 是**同一份** wasm-bindgen
 * 产物的两个文件名（core/wasm/build.ps1 第 4 步直接 Copy-Item，md5 完全相同）。
 * 运行期按模块名各下一份 = 白下 3.63MB(gzip) + 各自实例化 19.7MB。
 * 这里归一到同一个缓存键与同一个实例：先被请求的规范名负责真正 fetch。
 *
 * 规约：新增真正独立的产物时必须同时新增构建步骤（不能只加名字），否则会被误归一。
 */
const WASM_ARTIFACT_ALIASES: Partial<Record<WasmModule, WasmModule>> = {
  'damage-core': 'battle-core',
};

/** 归一为磁盘上真实存在的产物名（同一份产物的多个入口名 → 单点） */
export function resolveWasmArtifact(module: WasmModule): WasmModule {
  return WASM_ARTIFACT_ALIASES[module] ?? module;
}

/** 获取模块加载状态 */
/** 同步访问已就绪的 WASM 实例（未加载/加载中 → null；不触发加载）。
 *  供启动预热后同步消费的轻量查询（如特性速度预览表）。 */
export function getCachedWasmModule(module: WasmModule): Record<string, unknown> | null {
  return instances.get(resolveWasmArtifact(module)) ?? null;
}

/**
 * 测试专用：向缓存注入伪造 WASM 实例（node 测试环境无真实 .wasm）。
 * 仅测试代码可调用；生产路径一律走 loadWasmModule 真实加载。
 */
export function __setCachedWasmModuleForTests(
  module: WasmModule,
  exports: Record<string, unknown> | null,
): void {
  const key = resolveWasmArtifact(module);
  if (exports == null) instances.delete(key);
  else instances.set(key, exports);
}

export function getLoadState(module: WasmModule): LoadState {
  return states.get(resolveWasmArtifact(module)) ?? 'idle';
}

/** 真正拉取并实例化某个产物名（不含缓存/状态机，供 loadWasmModule 复用） */
async function instantiateArtifact(
  artifact: WasmModule,
  callbacks?: LoadCallbacks,
): Promise<Record<string, unknown>> {
  // 动态导入 WASM 胶水（wasm-bindgen web target 产物，位于 public/wasm/）。
  // 2026-09-01 实测修复：Vite base='/app/' 下 public 挂载于 /app/wasm/，绝对路径 /wasm/* 404。
  const wasmModule = await import(/* @vite-ignore */ `${import.meta.env.BASE_URL}wasm/${artifact}.js`);
  callbacks?.onProgress?.(50);

  // web target：default() 无参调用完成初始化（fetch + instantiate）。
  // 注意：default() 的返回值是底层 instance.exports（原始 ABI，字符串参数
  // 会被强转指针），真正的胶水函数是模块的【具名导出】。因此这里只调用
  // default() 做初始化，实例缓存具名导出对象（battle_start 等字符串参数
  // 函数依赖胶水包装层做 ptr/len 转换；JsValue 参数函数同样安全）。
  await wasmModule.default();
  callbacks?.onProgress?.(90);
  return wasmModule as Record<string, unknown>;
}

/** 按需加载 WASM 模块，返回导出对象（含各 #[wasm_bindgen] 函数） */
export async function loadWasmModule(
  module: WasmModule,
  callbacks?: LoadCallbacks,
): Promise<Record<string, unknown>> {
  // 别名归一（ADR-215 D2）：damage-core / battle-core 同一份产物，共用缓存键与实例
  const key = resolveWasmArtifact(module);

  // 已缓存 → 直接返回
  const cached = instances.get(key);
  if (cached) return cached;

  // 已在加载 → 等待
  if (states.get(key) === 'loading') {
    return new Promise((resolve, reject) => {
      const check = setInterval(() => {
        const state = states.get(key);
        if (state === 'ready') {
          clearInterval(check);
          resolve(instances.get(key)!);
        } else if (state === 'error') {
          clearInterval(check);
          reject(new Error(`WASM module ${key} failed to load`));
        }
      }, 100);
    });
  }

  states.set(key, 'loading');
  callbacks?.onProgress?.(10);

  try {
    let wasmModule: Record<string, unknown>;
    try {
      wasmModule = await instantiateArtifact(key, callbacks);
    } catch (primaryError) {
      // 兜底：规范名产物在部署里缺失（单侧产物未上传）→ 用调用方原名再试一次。
      // 别名两侧是同一份字节，只有在产物缺失时才可能走到这里。
      if (key === module) throw primaryError;
      console.warn(`[wasm] ${key} 产物加载失败，回退 ${module} 重试:`, primaryError);
      wasmModule = await instantiateArtifact(module, callbacks);
    }

    instances.set(key, wasmModule);
    states.set(key, 'ready');
    callbacks?.onProgress?.(100);

    return wasmModule;
  } catch (error) {
    states.set(key, 'error');
    const err = error instanceof Error ? error : new Error(String(error));
    callbacks?.onError?.(err);
    throw err;
  }
}

/** 预加载模块（后台静默加载，不阻塞 UI） */
export function preloadWasmModule(module: WasmModule): void {
  // 延迟加载，避免与首屏渲染竞争
  setTimeout(() => {
    loadWasmModule(module).catch(() => {
      // 预加载失败静默处理，用户进入功能页时再尝试
    });
  }, 2000);
}