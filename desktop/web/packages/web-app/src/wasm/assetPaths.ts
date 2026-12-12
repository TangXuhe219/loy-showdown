/**
 * ADR-469 D1：军师 Worker 资源链 URL **单源**（wasm 胶水 + 三张价值网 ONNX）。
 *
 * 背景（2026-12-12 实机 `nets=cell:0/leaf:0`、Worker 空载纯 rollout）：
 * 同一批资产 URL 此前散落在 `advisorWorker.ts`（glue 动态 import + 两岗 onnx）与
 * `battleCore.ts`（对手网 + 两岗 onnx）各自 `import.meta.env.BASE_URL` 拼接，
 * 子路径部署（`/app/`）或 BASE_URL 取值差异时会出现「主窗能载、Worker 载不到」的
 * 分叉，且失败点难以定位。收敛到本文件后只有一个 base 取值点（L1-016 收敛不变量）。
 *
 * 实际行为：三个函数都返回**站点内绝对路径**（带部署前缀），
 * 如 BASE_URL=`/app/` ⇒ `advisorNetUrl('cell')` = `/app/` + cell 岗相对路径（见 netBytes）。
 * 非法/缺失 BASE_URL 时回落 `'/'`（与 Vite 构建默认一致）。
 *
 * 价值网**文件路径**（相对项目根的 onnx 路径）唯一真相源在 `./netBytes`（IPC 通道同源）；
 * 本文件只负责拼部署前缀。http 路径仍是 Tauri 之外 / IPC 失败时的合法回退。
 *
 * 守卫：`tests/workerAssetPathsGate.test.ts` 扫源码，禁止 `advisorWorker.ts` /
 * `battleCore.ts` / 本文件再出现价值网文件名字面量（防回潮）。
 */

import { BUNDLED_MODEL_REL_PATHS } from './netBytes';

/** 唯一 base 取值点：Vite 注入的部署前缀；dev / 无注入时回落 `'/'`。 */
const base: string = import.meta.env.BASE_URL ?? '/';

/** Worker 侧 wasm-bindgen 胶水 URL（产物在 `public/wasm/`，不进打包图，动态 import）。 */
export function wasmGlueUrl(): string {
  return `${base}wasm/battle-core.js`;
}

/**
 * 军师两岗价值网 URL（observed 训练口径，ADR-179 A+B）。
 * - `cell` = post-action cell-net（治换人估值虚高）；
 * - `leaf` = decision-point student（治随机 rollout 叶评估 artifact）。
 */
export function advisorNetUrl(kind: 'cell' | 'leaf'): string {
  return `${base}${BUNDLED_MODEL_REL_PATHS[kind]}`;
}

/** 对手价值网 URL（3008 维 omniscient 口径；仅对局 AI side 1 叶评估，ADR-179）。 */
export function opponentNetUrl(): string {
  return `${base}${BUNDLED_MODEL_REL_PATHS.opponent}`;
}
