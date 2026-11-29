/**
 * `TruthOrigin` / `EvidenceOrigin` 的**类型级判据**（L1-020 视觉零权级 · RM-REC-001）。
 *
 * 判据机制（当前实际实现）：`@ts-expect-error` 只在下一行**确实报错**时被消费；若哪天
 * 类型被放宽（例如给 `TruthOrigin` 加上 `'vision'`，或把 `origin` 形参改成 `string`），
 * 下面这些标注过的调用就不再报错，`tsc` 会以「未使用 '@ts-expect-error' 指令」失败。
 * 也就是说「违规写不进去」由编译器机械判定，不依赖评审记忆。
 *
 * 覆盖面：本文件在 `src/` 下，被 `tsconfig.json` 的 `include: ["src"]` 覆盖，
 * `npm run typecheck`（`tsc --noEmit`）即执行本判据；运行期不加载本文件。
 *
 * ✅ 符合 L1-020 / L2-004（无运行期依赖，纯编译期断言）
 */
import type { ApplyTruthField, EvidenceOrigin, TruthOrigin } from './truthOrigin';

/** 编译期夹具：两类来源各一个（`declare` 不产生运行期代码）。 */
export declare const truthOriginSample: TruthOrigin;
export declare const evidenceOriginSample: EvidenceOrigin;
/** 写入口示范实现的占位声明（签名形状见 `truthOrigin.ts` 的 `ApplyTruthField`）。 */
export declare const applyTruthField: ApplyTruthField;

/**
 * 被判据覆盖的调用集合。
 *
 * 导出只为避免 `noUnusedLocals` 误报；**不得**在业务代码里调用本函数（函数体内引用的是
 * 上面 `declare` 的占位实现，运行期并不存在）。
 */
export function typeAssertionsNeverCalled(): void {
  // ── ① 合法：三类真值来源（协议 / 引擎 / 配置）都可以写入 ──
  applyTruthField('protocol', 'roster.pet[0].name', '水灵灵');
  applyTruthField('engine', 'roster.pet[0].name', '水灵灵');
  applyTruthField('config', 'roster.pet[0].name', '水灵灵');
  applyTruthField(truthOriginSample, 'roster.pet[0].name', '水灵灵');

  // ── ② 违规：证据通道来源不得写入真值字段（L1-020 视觉零权级） ──
  // 下面每一行的下一行都必须报错；报错消失 ⇒ @ts-expect-error 未命中 ⇒ 本文件编译失败。
  // @ts-expect-error 证据来源变量不得占用真值来源形参（视觉/OCR/人工恒零权级）
  applyTruthField(evidenceOriginSample, 'roster.pet[0].name', '水灵灵');
  // @ts-expect-error 视觉字面量不得占用真值来源形参
  applyTruthField('vision', 'roster.pet[0].name', '水灵灵');
  // @ts-expect-error OCR 字面量不得占用真值来源形参
  applyTruthField('ocr', 'roster.pet[0].name', '水灵灵');
  // @ts-expect-error 人工录入字面量同样不是真值来源（须先落成用户配置）
  applyTruthField('manual', 'roster.pet[0].name', '水灵灵');
}
