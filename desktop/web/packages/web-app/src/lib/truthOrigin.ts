/**
 * 真值来源 / 证据来源的**类型级隔离**（L1-020 视觉零权级 · RM-REC-001）。
 *
 * 背景：`L1-020` 规定视觉 / OCR 恒为零权级（只允许做冲突检测与校准提示，禁止写入任何
 * 字段、禁止填补协议缺口）。该规则此前只有文字 + 提交阶段事后 diff 扫描
 * （`tools/guards/vision_write_guard.py`），约束不到"写入 API 的形参能不能塞进视觉来源"
 * 这一层——本模块在同一层补上类型约束。
 *
 * ## 当前实际实现效果（不是计划）
 * 1. `TruthOrigin` 只包含**协议帧 / 引擎 / 用户配置**三类，与 L1-020 的三类合法来源一一对应；
 *    `EvidenceOrigin` 只包含**视觉 / OCR / 人工**三类**证据通道**来源。
 * 2. 两者是**互不相交**的字面量联合类型：
 *    - 把 `EvidenceOrigin` 的变量传给形参为 `TruthOrigin` 的调用 ⇒ `tsc` 报错；
 *    - 把 `'vision'` / `'ocr'` 字面量直接传给该形参 ⇒ `tsc` 报错。
 *    这两条由 `truthOrigin.type-test.ts` 的 `@ts-expect-error` 断言机械判定（类型一旦被放宽，
 *    `@ts-expect-error` 反而会因"未命中"而编译失败）。
 * 3. 本模块**不提供**任何 `asTruthOrigin()` / `From` 式转换、宽化函数或断言辅助：
 *    证据来源要变成真值，唯一路径是重新取得协议 / 引擎 / 配置来源，而不是"转换"。
 *    因此这里只有类型与只读取值清单，**没有任何运行期函数**。
 * 4. 下方 `ApplyTruthField` 是**写入口的示范契约**：其它写入口（如 `setCarriedSkills` /
 *    `upsertSidePet` / `replaceRuntimeSkill`）按同形收窄——把来源参数声明为必填的
 *    `origin: TruthOrigin`，而不是可选 / 自由的 `string`。
 *
 * ## 为什么不加 brand（可辨识名义类型）
 * branded 类型会迫使所有调用点先经工厂函数构造来源值，那个工厂本身就成了可被滥用的
 * 转换入口（`asTruthOrigin(ocrResult)` 一行就能过编译）；字面量联合 + 下方「互斥编译期
 * 断言」已经让 `tsc` 拒绝越界赋值，而调用点直接写 `'protocol'` 即可，零包装零摩擦。
 *
 * ✅ 符合 L1-020（视觉零权级）/ L1-016（来源分类单源）/ L2-004（纯类型模块，可脱离平台校验）
 */

/**
 * 允许写入真值的来源（L1-020 三类合法来源）。
 *
 * 取值语义：`protocol` = 协议帧；`engine` = 引擎演算结果；`config` = 用户配置 / 导入配置。
 * 加来源时**只能**加这三类之内的别名，不得把证据通道（视觉 / OCR / 人工）并入本清单——
 * 并入会让 `TruthOrigin` 与 `EvidenceOrigin` 出现交集，`TruthEvidenceDisjoint` 立即编译失败。
 */
export const TRUTH_ORIGINS = ['protocol', 'engine', 'config'] as const;

/** 真值来源（写入口 `origin` 形参的唯一合法类型）。 */
export type TruthOrigin = (typeof TRUTH_ORIGINS)[number];

/**
 * 证据通道来源：可以上屏、留痕、参与冲突检测与校准提示，**不得**写入任何真值字段。
 *
 * 取值语义：`vision` = 图像识别（小头像 / 技能栏 / 横幅等）；`ocr` = 文字识别；
 * `manual` = 人工录入（属于"人给的证据"，不等于用户配置：未落成 config 前不进真值）。
 */
export const EVIDENCE_ORIGINS = ['vision', 'ocr', 'manual'] as const;

/** 证据通道来源（只允许进证据 / 展示 / 冲突检测通道）。 */
export type EvidenceOrigin = (typeof EVIDENCE_ORIGINS)[number];

/** 编译期断言工具：`Assert<false>` 直接违反约束 `extends true` ⇒ 编译失败。 */
type Assert<T extends true> = T;

/**
 * 编译期互斥断言：真值来源与证据来源的取值集合**必须没有交集**。
 *
 * 实际效果：若有人把 `'vision'` / `'ocr'` / `'manual'` 加进 `TRUTH_ORIGINS`（或把
 * `'protocol'` 加进 `EVIDENCE_ORIGINS`），`Extract<...>` 不再为 `never`，本类型会实例化成
 * `Assert<false>`，`npm run typecheck` 当场失败——「两类来源不同」不靠命名区分，靠编译器。
 */
export type TruthEvidenceDisjoint = Assert<
  Extract<TruthOrigin, EvidenceOrigin> extends never ? true : false
>;

/**
 * **写入口示范契约**（L1-020 的写入口形状）。
 *
 * 用法：写入口把来源参数声明为必填的 `origin: TruthOrigin`，而不是 `origin?: string`;
 * 调用方只能传 `'protocol' | 'engine' | 'config'`，传视觉 / OCR 来源（变量或字面量）
 * 都会被 `tsc` 拒绝。真实实现由业务模块提供，本模块只固定签名形状。
 *
 * 参数顺序固定为「来源 → 字段 → 值」：来源是**必填第一参**，避免"忘了传来源"退化成
 * 可选参数后静默通过（可选来源 = 无从判定，等于放弃约束）。
 */
export type ApplyTruthField<T = unknown> = (
  origin: TruthOrigin,
  field: string,
  value: T,
) => void;
