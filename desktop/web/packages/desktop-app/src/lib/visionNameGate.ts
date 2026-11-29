/**
 * 视觉名**闭集闸**（叶子模块，2026-10-28 从 `assistantAutoPoller.resolveVisionName` 抽出）。
 *
 * 用户口径（2026-10-19「视觉只做辅助，禁直填 OCR 名」/ 2026-10-20 F-163）：任何 OCR 名必须
 * 落进**已知闭集**（图鉴名 / 协议名单 / 带入名单）才允许使用，且只接受「完全一致」或
 * 「同长编辑距离 1」的纠错；闭集外一律拒收（返回 null，调用方按降级口径处理）。
 *
 * 抽取原因（实锤 2026-10-28 · v1.0.25 报错 `敌=三`）：闭集解析此前只存在于
 * `assistantAutoPoller` 的身份链（reveal / reconcile），**面板显示链与场景判据都没过闸** ⇒
 * 无会话密钥时两块名字框里的任意 UI 文本（左「画面」右「三」）被直接当成精灵名推上浮窗，
 * 同时把非对战画面判成 battle。三条链共用同一实现（L1-016 / L2-011），禁止第二份副本。
 *
 * 本模块**不 import 任何业务模块**——归一化键函数由消费方注入（`registerVisionNameKey`），
 * 避免把 wasm / 协议栈拉进叶子层形成循环依赖（本项目有过白屏史）。
 */

/** 归一化键函数（繁→简 + 去空白口径由调用方注入，缺省仅去不可见字符+trim）。 */
type VisionNameKeyFn = (raw: string) => string;

const INVISIBLE_RE = /[\u200b-\u200d\ufeff ]/g;

let keyOf: VisionNameKeyFn = (raw) => (raw ?? '').replace(INVISIBLE_RE, '').trim();

/** 统一键口径：归一化 + 去全部空白（OCR 常在字间插空白）。 */
function normKey(raw: string): string {
  return keyOf((raw ?? '').replace(INVISIBLE_RE, '').trim()).replace(/\s+/g, '');
}

/**
 * 注册归一化键函数（幂等；与图鉴/名单同口径）。
 *
 * 未注册时退化为「去不可见字符 + 严格相等」，与紧闭集语义一致（只会更保守，不放行脏串）。
 * 注册点 = `battleFieldRecognition`（轮询链与扫描页的共同依赖，先于任何一帧识别求值）。
 */
export function registerVisionNameKey(fn: VisionNameKeyFn): void {
  keyOf = fn;
}

/** 全局闭集（图鉴名池；由运行时把已加载的图鉴/头像索引注册进来）。 */
let poolNames: string[] = [];
const poolKeys = new Set<string>();

/**
 * 注册全局闭集名（幂等合并，按归一化键去重）。
 *
 * 生产注册点 = `assistantAutoPoller.ensureHeadIndex`（图鉴头像索引加载完成处）——
 * 该索引的 `petName` 即图鉴全量精灵名，是面板显示链与场景判据唯一可用的同步闭集。
 */
export function registerVisionNamePool(names: readonly string[]): void {
  for (const raw of names) {
    const name = (raw ?? '').trim();
    if (!name) continue;
    const key = normKey(name);
    if (!key || poolKeys.has(key)) continue;
    poolKeys.add(key);
    poolNames.push(name);
  }
}

/** 清空全局闭集（测试/切库用；生产不调用）。 */
export function resetVisionNamePool(): void {
  poolNames = [];
  poolKeys.clear();
}

/**
 * 从头像/图鉴索引（`{ petName, form }`）注册闭集：家族名 + 「名（形态）」两种写法
 * （场上名可能是形态名，与 `buildCatalogNameIndex` 的展示口径一致）。
 *
 * 注册点 = 两处 `ensureHeadIndex`（轮询链 / 首发链各自的索引缓存，均在图鉴索引加载完成处）；
 * 映射逻辑收敛在本函数，禁止在调用侧各写一份。
 */
export function registerVisionNamePoolFromHeadIndex(
  entries: ReadonlyArray<{ petName?: string; form?: string }>,
): void {
  registerVisionNamePool(
    entries.flatMap((e) => {
      const base = (e.petName ?? '').trim();
      const form = (e.form ?? '').trim();
      return base ? (form ? [base, `${base}（${form}）`] : [base]) : [];
    }),
  );
}

/** 全局闭集是否已就绪（未就绪时调用方须按「不猜」处理，不得放行裸 OCR）。 */
export function hasVisionNamePool(): boolean {
  return poolNames.length > 0;
}

/** 全局闭集快照（只读；调用方自行拼接本侧名单候选）。 */
export function visionNamePool(): readonly string[] {
  return poolNames;
}

/**
 * 视觉名闭集解析：`raw` 必须落进 `candidates`（本侧名单/图鉴池）才返回规范名。
 *
 * 规则（F-163 既定口径，勿放宽）：
 * - 清洗不可见字符后为空 ⇒ null；
 * - 与候选**完全一致**（归一化后）⇒ 采信，返回候选侧写法（调用方口径：名单权威在前）；
 * - 仅当**同长度、编辑距离恰好 1、长度 ≥3** 时接受纠错（艺术字体单字误读）；
 * - 其余（短名、长名、多候选竞争）⇒ null（拒收，不猜）。
 *
 * 注意：**只查 `candidates`**，不自动并入全局池——身份链需要「名单权威」，显示链
 * 须由调用方显式把 `visionNamePool()` 拼进候选，两者口径不同不可互换。
 */
export function resolveVisionName(
  raw: string,
  candidates: readonly string[],
): { name: string; corrected: boolean } | null {
  const clean = (raw ?? '').replace(INVISIBLE_RE, '').trim();
  if (!clean) return null;
  const key = normKey(clean);
  if (!key) return null;
  // 按归一化键去重：调用方常把「本侧名单 ∪ 图鉴池」直接拼接，同一只精灵会出现两次；
  // 重复项会让下方「唯一纠错候选」判定失效（near.length === 1 恒假）⇒ 必须先去重。
  const seenKeys = new Set<string>();
  const pool = candidates
    .map((n) => (n ?? '').trim())
    .filter((n) => {
      if (!n) return false;
      const k = normKey(n);
      if (!k || seenKeys.has(k)) return false;
      seenKeys.add(k);
      return true;
    });
  const exact = pool.find((n) => normKey(n) === key);
  if (exact) return { name: exact, corrected: exact !== raw };
  // 同长度、编辑距离 1、长度 ≥3 才允许纠错（OCR 单字错常见；短名/长名一律不纠）。
  if (key.length < 3) return null;
  const near = pool.filter((n) => {
    const nk = normKey(n);
    if (nk.length !== key.length) return false;
    let diff = 0;
    for (let i = 0; i < nk.length; i += 1) {
      if (nk[i] !== key[i]) diff += 1;
      if (diff > 1) return false;
    }
    return diff === 1;
  });
  if (near.length === 1) return { name: near[0], corrected: true };
  return null;
}

/**
 * 文本是否是**已知精灵名**（全局图鉴闭集，完全一致口径）。
 *
 * 闭集未就绪时恒 false（调用方须自带兜底判据，不得把 false 当成「不是名字」的结论）。
 */
export function isKnownVisionName(raw: string): boolean {
  const key = normKey(raw);
  return key.length > 0 && poolKeys.has(key);
}

/**
 * 文本里**是否提到某个已知精灵名**（包含口径，用于场景判据）。
 *
 * 名字框 OCR 常把等级/血量等邻域文本一起读进来（「60级 陨星虫」），严格相等会误杀真对战帧，
 * 故场景判据用包含匹配；只认长度 ≥2 的池内名（单字名易假阳性）。
 */
export function mentionsKnownPetName(raw: string): boolean {
  const key = normKey(raw);
  if (!key) return false;
  for (const k of poolKeys) {
    if (k.length >= 2 && key.includes(k)) return true;
  }
  return false;
}

/**
 * 文本是否**像名字**（结构判据）：去空白后 ≥2 个字符、不含数字/ASCII 字母标点。
 *
 * 依据（2026-10-28 实锤 v1.0.25 报错 `敌=三`）：单字「三」这类 UI 残片不是精灵名，精灵名
 * 最短 2 字。该判据只在**图鉴闭集未就绪**时单独兜底（闭集就绪时由 `mentionsKnownPetName` 接管）。
 */
export function looksLikePetNameText(text: string): boolean {
  const compact = (text ?? '').replace(/\s+/g, '');
  if (compact.length < 2) return false;
  return !/[0-9A-Za-z]/.test(compact);
}

/**
 * 对战家族名字判据（场景检测主信号，2026-10-28 实锤 v1.0.25 报错 `敌=三`）。
 *
 * 旧判据只要求两块名字区域**非空**——无会话密钥时会话结束后的任意界面（设置页等）也能在
 * 这两块框里留下 UI 文本（左「画面」右「三」），于是把非对战画面判成 battle、把裸 OCR 字
 * 当精灵名推上浮窗。现判据：
 * - 图鉴闭集就绪 ⇒ **至少一侧必须提到已知精灵名**（包含口径，容忍等级/血量混读）；
 *   两侧都查无此名 ⇒ 判非对战（v1.0.25 实锤现场）。
 * - 闭集未就绪（图鉴未加载）⇒ 退回结构判据（两侧 ≥2 字、无数字/ASCII），不劣于旧版。
 *
 * 误杀兜底：闭集在场的真对战帧若两侧名字都被 OCR 读坏，仍可由技能栏判据（② `skill_1_name`）
 * 接手，不会整局漏判。
 */
export function isBattlePetNameSignal(names: readonly string[]): boolean {
  if (names.length === 0) return false;
  if (hasVisionNamePool()) return names.some((n) => mentionsKnownPetName(n));
  return names.every((n) => looksLikePetNameText(n));
}
