/**
 * 阵容码编解码**门面**（ADR-064 D3：协议逻辑经 WASM 运行期消费 + 枚举表构建期生成）
 *
 * 本模块不再持有任何协议实现（旧 TS 实现已在 ADR-064 收敛批删除）：
 * - **协议逻辑**（填充式 Base64 / 整码与精灵段编解码 / DJB2 哈希 / 备注解析 / 性格±覆盖反查）
 *   → `core/lineup-code`（crate）经 `core/wasm` 的 `lineup_*` 导出运行期调用（wasm-bindgen 同步
 *   函数，异步只发生在**加载**阶段 —— `ensureLineupCodec()` 收口）；
 * - **枚举表**（性格 / 血脉 / 两套属性编码空间 / 共鸣魔法 / 随机槽哨兵）
 *   → `./lineupTables.generated.ts`（由 `tools/gen_lineup_tables.py` 从 crate 的 `dump_tables`
 *   构建期生成，入库 + 陈旧闸门 `tools/check_lineup_tables_fresh.py`）。**渲染路径**
 *   （`NatureStatSelector` 的性格表查询）无法 await，故表必须同步可用（ADR-064 D3）。
 *
 * ## 异步契约（调用方必读）
 *
 * 协议函数**全部返回 Promise**（函数名保持不变，故 `tsc --noEmit` 会报出所有漏改调用点）；
 * 表常量仍为同步值。异步边界失败必须显式：加载失败抛
 * [`LineupCodecUnavailableError`]（`messageKey = 'lineup_code_codec_unavailable'`），
 * 由服务层 / 页面翻成双语用户文案 —— **禁止静默吞掉**（ADR-064 §四 遗留项收敛）。
 *
 * ## 与旧 TS 实现的口径差异（ADR-064 记录，均已采用 Rust 口径）
 *
 * 1. `encodeLineupCode` 不再丢弃「表内未收录的 magicId」：Rust / FFI 为**原样编码**，旧 TS 为
 *    静默丢弃（`decode → encode` 丢字段 = 静默数据丢失）。若要「只显示已上线魔法」，在**展示层**
 *    用 `isKnownMagicId()` 过滤，不要在编码路径丢数据；
 * 2. `encodeLineupCode` 委托 `lineup_encode_code_with_slots`（保留**中间空槽位**为 35 个 `0`）——
 *    旧 TS 同名函数即此语义（按位写入 `pets[i]`，`null` 保留）；
 * 3. 非法码口径：整码解码一律折叠为 `null`（不抛错，ADR-063 D7）；分段 API 抛错，消息与
 *    Kotlin / FFI 逐字一致（`阵容码含非法字符: 'x'`）。
 *
 * ✅ 符合 L1-003（UI 仅渲染）/ L1-012（WASM 边界集中）/ L1-016（协议单一实现，禁端侧副本）/
 *    L1-018（枚举表单一真相源）
 */
import { loadWasmModule } from '../wasm/loader';

// ──────────────────────────────────────────────
// 枚举表（同步；构建期生成物，禁止手改）
// ──────────────────────────────────────────────

/**
 * 表常量再导出（import 名与旧实现逐字一致，消费方零改动）。
 *
 * 单一真相源 = `core/lineup-code`；改表请改 Rust 后重跑 `python tools/gen_lineup_tables.py`。
 */
export {
  NATURE_ID_TO_NAME,
  NATURE_ID_TO_MODIFIER,
  NATURE_NAME_TO_ID,
  BLOOD_ID_TO_BLOODLINE_NAME,
  BLOOD_ID_TO_IDENTIFIER,
  PERCENT_ATTR_TO_STAT,
  STAT_TO_PERCENT_ATTR,
  NON_PERCENT_ATTR_TO_STAT,
  STAT_TO_NON_PERCENT_ATTR,
  MAGIC_NAME_TO_ID,
  MAGIC_ID_TO_NAME,
  ELEMENT_TO_GAME_UNIT_TYPE,
  RANDOM_PET_BASE,
  RANDOM_IV_SENTINEL,
  RANDOM_SKILL_GAME_ID,
} from './lineupTables.generated';

// ──────────────────────────────────────────────
// 数据模型（跨语言契约：字段名与 Rust DTO / FFI record 同名同义，L1-012）
// ──────────────────────────────────────────────

/** 解码后的单只精灵信息（= Rust `DecodedPetInfo` / FFI `FfiLineupPet`）。 */
export interface DecodedPetInfo {
  baseConfId: number;
  bloodId: number;
  natureId: number;
  /** 个体值加点的属性类型列表（最多 3 个，**PERCENT 枚举 79-84**） */
  ivAttributes: number[];
  /** 技能 ID 列表（4 个，0 表示空槽位；随机精灵为 4 个随机技能哨兵） */
  skillIds: number[];
  /** 性格正面属性类型（**非 PERCENT 枚举 1-6**；0 = 未修正） */
  posAttrType: number;
  /** 性格负面属性类型（**非 PERCENT 枚举 1-6**；0 = 未修正） */
  negAttrType: number;
}

/** 解码后的阵容信息（= Rust `DecodedLineup` / FFI `FfiLineupDecoded`）。 */
export interface DecodedLineup {
  version: number;
  /** 码内宠物数量（含空槽位；3v3 长度变体下仍为码内 petNum 字符值） */
  petNum: number;
  /** 解码后的宠物列表（**已跳过空槽位**，故长度可能小于 petNum） */
  pets: DecodedPetInfo[];
  /** 共鸣魔法道具 ID（null = 不携带；码内 `"0000"` 段） */
  magicId: number | null;
  teamType: number | null;
}

/** 编码输入（= Rust `LineupToEncode` / FFI `FfiLineupToEncode`）。 */
export interface LineupToEncode {
  version: number;
  /** 待编码槽位数（Rust 侧钳制到 1..=6） */
  petNum: number;
  /** 各槽位宠物（null = 空槽 → 精灵段 35 个 `0`、属性段 `"0000"`） */
  pets: Array<DecodedPetInfo | null>;
  magicId: number | null;
  teamType?: number | null;
}

/** 阵容码备注条目（= Rust `PetCommentEntry` / FFI `FfiLineupCommentEntry`）。 */
export interface LineupCommentEntry {
  petName: string;
  skillNames: string[];
}

// ──────────────────────────────────────────────
// WASM 编解码器加载（幂等；异步只发生在加载阶段）
// ──────────────────────────────────────────────

/**
 * 编解码器（WASM）不可用错误。
 *
 * `messageKey` = i18n 键，由服务层 / 页面翻成用户文案（zh-CN / en-US 双语已补全）；
 * 直接消费门面的调用方可用 `instanceof` 判定后自行提示。**禁止忽略不报**（ADR-064 §四）。
 */
export class LineupCodecUnavailableError extends Error {
  readonly messageKey = 'lineup_code_codec_unavailable';

  constructor(cause?: unknown) {
    const detail = cause instanceof Error ? cause.message : String(cause ?? 'unknown');
    super(`阵容码编解码器（WASM）不可用: ${detail}`);
    this.name = 'LineupCodecUnavailableError';
  }
}

/**
 * WASM 导出签名（与 `core/wasm/src/lib.rs` 的 `lineup_*` 导出逐名对齐；与 `core/ffi` 同构）。
 *
 * 全部 `?` 可选：产物未重新构建（旧版 wasm）时缺失导出 → 由 `ensureLineupCodec()` 统一报
 * 「编解码器不可用」，而不是在调用点 `TypeError: undefined is not a function`。
 * `Option<T>` 出参在 JS 侧为 `undefined`（本门面统一归一到 `null`，贴合既有 TS 类型）。
 */
interface LineupWasmExports {
  lineup_decode_code?: (code: string) => unknown;
  lineup_encode_code?: (lineup: unknown) => string;
  lineup_encode_code_with_slots?: (lineup: unknown) => string;
  lineup_decode_pet_info?: (pet: string, attr: string) => unknown;
  lineup_encode_pet_info?: (pet: unknown) => string;
  lineup_encode_filled_base64?: (num: number, requiredBits: number) => string;
  lineup_decode_filled_base64?: (encoded: string) => number;
  lineup_hash_code?: (code: string) => string;
  lineup_parse_comment_entries?: (text: string) => unknown;
  lineup_parse_skill_names_from_comment?: (text: string) => unknown;
  lineup_parse_pet_names_from_comment?: (text: string) => string[];
  lineup_nature_id_to_name?: (id: number) => string | undefined;
  lineup_nature_id_to_modifier?: (id: number) => unknown;
  lineup_nature_name_to_id?: (name: string) => number | undefined;
  lineup_parse_nature_id?: (nature: string) => number;
  lineup_resolve_effective_nature_id?: (natureId: number, posAttrType: number, negAttrType: number) => number | undefined;
  lineup_blood_id_to_bloodline_name?: (bloodId: number) => string | undefined;
  lineup_blood_id_to_identifier?: (bloodId: number) => string | undefined;
  lineup_parse_bloodline_id?: (bloodline: string) => number;
  lineup_bloodline_to_blood_id?: (bloodline: string | null) => number;
  lineup_percent_attr_to_stat?: (attrType: number) => string | undefined;
  lineup_non_percent_attr_to_stat?: (attrType: number) => string | undefined;
  lineup_stat_to_percent_attr?: (stat: string) => number | undefined;
  lineup_stat_to_non_percent_attr?: (stat: string) => number | undefined;
  lineup_magic_id_to_name?: (magicId: number) => string | undefined;
  lineup_magic_id_by_name?: (name: string) => number | undefined;
  lineup_is_known_magic_id?: (magicId: number) => boolean;
  lineup_is_random_pet?: (baseConfId: number) => boolean;
  lineup_random_pet_random_type?: (baseConfId: number) => string | undefined;
  lineup_element_to_game_unit_type?: (element: string) => number | undefined;
  lineup_game_unit_type_to_element?: (unitType: number) => string | undefined;
  lineup_random_pet_base?: () => number;
  lineup_random_skill_game_id?: () => number;
  lineup_random_iv_sentinel?: () => number;
  lineup_tables_json?: () => string;
}

/** 已就绪的导出对象（null = 未加载）；`inflight` 收敛并发加载（重复调用幂等）。 */
let codec: LineupWasmExports | null = null;
let inflight: Promise<void> | null = null;

/**
 * 加载并置就绪阵容码编解码器（幂等；重复调用 / 并发调用只加载一次）。
 *
 * 加载的是 `core/wasm` 产物中**同一份** crate 二进制（`public/wasm/damage-core.js`，与
 * `damage-core` / `battle-core` 为同一 wasm 的等名副本；此处选 `damage-core` = 团队编辑页
 * 既有 `team-advisor` 桥已加载的模块，避免二次实例化同一 2.5MB 二进制）。
 *
 * 失败：抛 [`LineupCodecUnavailableError`]，并**清空 inflight**以允许后续重试（加载器仅在
 * 成功时缓存实例）。
 */
export async function ensureLineupCodec(): Promise<void> {
  if (codec) return;
  if (!inflight) {
    inflight = (async () => {
      let mod: Record<string, unknown>;
      try {
        mod = await loadWasmModule('damage-core');
      } catch (err) {
        inflight = null;
        throw new LineupCodecUnavailableError(err);
      }
      const exports = mod as unknown as LineupWasmExports;
      if (typeof exports.lineup_decode_code !== 'function') {
        // 旧版 wasm 产物（未重新构建）——显式报缺失而非在调用点 TypeError
        inflight = null;
        throw new LineupCodecUnavailableError('wasm 产物缺少 lineup_* 导出（需重新构建 core/wasm）');
      }
      codec = exports;
    })();
  }
  return inflight;
}

/** 取已就绪导出（内部；未就绪时先 await `ensureLineupCodec()`）。 */
async function wasm(): Promise<LineupWasmExports> {
  await ensureLineupCodec();
  if (!codec) throw new LineupCodecUnavailableError('codec not ready');
  return codec;
}

/** wasm 抛出的错误值（`Err(JsValue::from_str(..))` = 字符串）归一为 `Error`（消息逐字保留）。 */
function toError(value: unknown): Error {
  return value instanceof Error ? value : new Error(String(value));
}

/** `Option<T>`（JS `undefined`）→ 门面既有 TS 类型的 `null`。 */
function orNull<T>(value: T | undefined | null): T | null {
  return value ?? null;
}

/** 归一化单只精灵 → wasm DTO（缺省字段补空：Rust `#[serde(default)]` 亦兼容，此处双保险）。 */
function toWasmPet(pet: DecodedPetInfo | null | undefined): Record<string, unknown> | null {
  if (!pet) return null;
  return {
    baseConfId: pet.baseConfId ?? 0,
    bloodId: pet.bloodId ?? 0,
    natureId: pet.natureId ?? 0,
    ivAttributes: pet.ivAttributes ?? [],
    skillIds: pet.skillIds ?? [],
    posAttrType: pet.posAttrType ?? 0,
    negAttrType: pet.negAttrType ?? 0,
  };
}

// ──────────────────────────────────────────────
// 协议：整码 / 分段编解码
// ──────────────────────────────────────────────

/**
 * 解码阵容码字符串（支持纯码 / 游戏复制的完整文本：`#` 备注行、说明文字、空行均被过滤）。
 *
 * 返回 `null` = 格式无效（含非法字符、长度白名单不符）；**不抛错**（ADR-063 D7 口径）。
 * 仅当编解码器不可用时 reject（[`LineupCodecUnavailableError`]）。
 */
export async function decodeLineupCode(encodedStr: string): Promise<DecodedLineup | null> {
  const value = (await wasm()).lineup_decode_code!(encodedStr);
  // wasm 侧 null（= 格式无效）与 undefined 一并折叠为 null
  return value == null ? null : (value as DecodedLineup);
}

/**
 * 编码阵容信息为阵容码字符串（与 `decodeLineupCode` 互逆）。
 *
 * 委托 `lineup_encode_code_with_slots`：**保留中间空槽位**（35 个 `0` + 属性段 `"0000"`），
 * 与旧 TS 实现的按位写入语义一致；`magicId` 原样编码（**不再丢弃表外魔法**，见文件头口径 1）。
 */
export async function encodeLineupCode(lineup: LineupToEncode): Promise<string> {
  const exports = await wasm();
  return exports.lineup_encode_code_with_slots!({
    version: lineup.version,
    petNum: lineup.petNum,
    pets: (lineup.pets ?? []).map(toWasmPet),
    magicId: lineup.magicId ?? null,
    // 旧实现为 `teamType ?? 0`；Rust 字段非 Option，显式归一（null 会让反序列化失败）
    teamType: lineup.teamType ?? 0,
  });
}

/**
 * 编码阵容信息为阵容码字符串（紧凑语义：空槽位只能落在尾部）。
 *
 * 与 `encodeLineupCode` 的差别仅在中间空槽位处理；Web 导出链路用 `encodeLineupCode` 即可。
 */
export async function encodeLineupCodeCompact(lineup: DecodedLineup): Promise<string> {
  return (await wasm()).lineup_encode_code!(lineup);
}

/** 解码单只精灵（35 字符精灵段 + 4 字符属性段）；段长不足 / 非法字符 → 抛错。 */
export async function decodePetInfo(petStr: string, attrStr: string): Promise<DecodedPetInfo> {
  try {
    return (await wasm()).lineup_decode_pet_info!(petStr, attrStr) as DecodedPetInfo;
  } catch (err) {
    throw toError(err);
  }
}

/** 编码单只精灵（35 字符）；`null` 或 `baseConfId === 0` → 35 个 `0`（空槽位）。 */
export async function encodePetInfo(pet: DecodedPetInfo | null): Promise<string> {
  try {
    return (await wasm()).lineup_encode_pet_info!(toWasmPet(pet));
  } catch (err) {
    throw toError(err);
  }
}

/** 数字 → 指定长度的填充式 Base64 字符串（负数钳 0；`requiredBits` 负数按 0）。 */
export async function encodeFilledBase64(originalNum: number, requiredBitNum: number): Promise<string> {
  return (await wasm()).lineup_encode_filled_base64!(originalNum, requiredBitNum);
}

/** 填充式 Base64 字符串 → 数字；字母表外字符 → 抛错（`阵容码含非法字符: 'x'`）。 */
export async function decodeFilledBase64(encodedStr: string): Promise<number> {
  try {
    return (await wasm()).lineup_decode_filled_base64!(encodedStr);
  } catch (err) {
    throw toError(err);
  }
}

// ──────────────────────────────────────────────
// 协议：哈希与备注解析（映射修复上报链路，对齐 Android / FFI）
// ──────────────────────────────────────────────

/** 阵容码短哈希（DJB2 32 位，i32 溢出语义；空 / 全空白 → `empty` 哨兵）。 */
export async function hashLineupCode(code: string): Promise<string> {
  return (await wasm()).lineup_hash_code!(code);
}

/**
 * 从阵容码完整文本解析每只精灵的备注条目（按出场顺序，**不按名去重**）。
 *
 * 同名多形态阵容（好友对战 4×同精灵，CORR-RECOG-003）按**位置**对齐解码槽位，故不去重。
 */
export async function parsePetCommentEntries(fullCode: string): Promise<LineupCommentEntry[]> {
  const value = (await wasm()).lineup_parse_comment_entries!(fullCode);
  return Array.isArray(value) ? (value as LineupCommentEntry[]) : [];
}

/**
 * 从备注解析 `精灵名 → 技能名列表` 索引（同名后者覆盖）。
 *
 * 实现说明：由 `parsePetCommentEntries`（出场序）折叠为 `Map`，以保留**首现插入序**——
 * wasm 的 `lineup_parse_skill_names_from_comment` 返回字典序条目（BTreeMap），折叠后迭代序
 * 与旧 TS 实现不同；本门面按出场序折叠以保持既有行为（`Map.get` 语义两者一致）。
 */
export async function parseSkillNamesFromComment(fullCode: string): Promise<Map<string, string[]>> {
  const result = new Map<string, string[]>();
  for (const entry of await parsePetCommentEntries(fullCode)) {
    result.set(entry.petName, entry.skillNames);
  }
  return result;
}

/** 从备注解析精灵名（按出场顺序，**首现去重**）。 */
export async function parsePetNamesFromComment(fullCode: string): Promise<string[]> {
  return (await wasm()).lineup_parse_pet_names_from_comment!(fullCode);
}

// ──────────────────────────────────────────────
// 协议：枚举查询（表外统一归一为 null，对齐旧 TS 实现）
// ──────────────────────────────────────────────

/**
 * `natureId` + `posAttr` / `negAttr` 段 → **实际生效**性格 ID。
 *
 * 游戏语义（`GetRealNatureName`）：`natureId` 为创建时随机到的原始性格，`posAttr` / `negAttr` 为
 * 性格修改道具改后的 ±属性类型，**分别判断**（道具可只改一侧），再按覆盖后的组合反查性格。
 * 返回 `null` = 无法组合出合法性格（`natureId` 无效且 pos / neg 残缺）。
 */
export async function resolveEffectiveNatureId(
  natureId: number,
  posAttrType: number,
  negAttrType: number,
): Promise<number | null> {
  return orNull((await wasm()).lineup_resolve_effective_nature_id!(natureId, posAttrType, negAttrType));
}

/** 性格 ID → 中文名（表外 → null）。 */
export async function natureIdToName(id: number): Promise<string | null> {
  return orNull((await wasm()).lineup_nature_id_to_name!(id));
}

/** 性格 ID → `[增加属性, 减少属性]`（表外 → null）。 */
export async function natureIdToModifier(id: number): Promise<[string, string] | null> {
  const value = (await wasm()).lineup_nature_id_to_modifier!(id) as
    | { increase: string; decrease: string }
    | null;
  return value ? [value.increase, value.decrease] : null;
}

/** 性格中文名 → 性格 ID（表外 → null）。 */
export async function natureNameToId(name: string): Promise<number | null> {
  return orNull((await wasm()).lineup_nature_name_to_id!(name));
}

/** 性格名（含加减项完整名，如「固执 物攻+ 魔攻-」）→ 性格 ID；未知兜底 1（两端 `parseNatureId` 口径）。 */
export async function parseNatureId(nature: string): Promise<number> {
  return (await wasm()).lineup_parse_nature_id!(nature);
}

/** 血脉 ID → 中文血脉名（CORR-LINEUP-001：属性中文名 +「系血脉」；表外 → null；1 = 普通系血脉）。 */
export async function bloodIdToBloodlineName(bloodId: number): Promise<string | null> {
  return orNull((await wasm()).lineup_blood_id_to_bloodline_name!(bloodId));
}

/** 血脉 ID → 本地血脉标识（`leader` / `type:<属性>`；表外 → null；1 = 普通系血脉）。 */
export async function bloodIdToBloodline(bloodId: number): Promise<string | null> {
  return orNull((await wasm()).lineup_blood_id_to_identifier!(bloodId));
}

/** 血脉中文名（含历史「石/幽灵/恶魔」写法）→ 血脉 ID；表外兜底 1（普通系血脉，proto PBT_COMMON）。 */
export async function parseBloodlineId(bloodline: string): Promise<number> {
  return (await wasm()).lineup_parse_bloodline_id!(bloodline);
}

/** 本地血脉标识（`leader` / `type:<属性>`）→ 血脉 ID；未知 / null → 1（普通系血脉，结构性兜底）。 */
export async function bloodlineToBloodId(bloodline: string | null): Promise<number> {
  return (await wasm()).lineup_bloodline_to_blood_id!(bloodline);
}

/** PERCENT 属性类型（79-84 / `natureData` 段）→ stat key（表外 → null）。 */
export async function percentAttrToStat(attrType: number): Promise<string | null> {
  return orNull((await wasm()).lineup_percent_attr_to_stat!(attrType));
}

/** 非 PERCENT 属性类型（1-6 / `posAttr`·`negAttr` 段）→ stat key（表外 → null）。 */
export async function nonPercentAttrToStat(attrType: number): Promise<string | null> {
  return orNull((await wasm()).lineup_non_percent_attr_to_stat!(attrType));
}

/** stat key → PERCENT 属性类型（`natureData` 段编码用；表外 → null）。 */
export async function statToPercentAttr(stat: string): Promise<number | null> {
  return orNull((await wasm()).lineup_stat_to_percent_attr!(stat));
}

/** stat key → 非 PERCENT 属性类型（`posAttr`·`negAttr` 段编码用；表外 → null）。 */
export async function statToNonPercentAttr(stat: string): Promise<number | null> {
  return orNull((await wasm()).lineup_stat_to_non_percent_attr!(stat));
}

/** 共鸣魔法道具 ID → 本地枚举名（表外 → null）。 */
export async function magicIdToName(magicId: number): Promise<string | null> {
  return orNull((await wasm()).lineup_magic_id_to_name!(magicId));
}

/** 共鸣魔法本地枚举名 → 道具 ID（表外 → null）。 */
export async function magicIdByName(name: string): Promise<number | null> {
  return orNull((await wasm()).lineup_magic_id_by_name!(name));
}

/**
 * 是否**表内**共鸣魔法（游戏可识别）。
 *
 * 用途 = 展示层过滤（如「只列已上线魔法」）；编码路径**不做**该校验（保 decode → encode
 * 逐字符往返，ADR-064 分歧 #1）。
 */
export async function isKnownMagicId(magicId: number): Promise<boolean> {
  return (await wasm()).lineup_is_known_magic_id!(magicId);
}

/** 游戏 `unit_type` → 属性英文枚举名（占位 / 表外 → null）。 */
export async function gameUnitTypeToElement(unitType: number): Promise<string | null> {
  return orNull((await wasm()).lineup_game_unit_type_to_element!(unitType));
}

/** 属性英文枚举名 → 游戏 `unit_type`（表外 → null）。 */
export async function elementToGameUnitType(element: string): Promise<number | null> {
  return orNull((await wasm()).lineup_element_to_game_unit_type!(element));
}

// ──────────────────────────────────────────────
// 随机精灵哨兵（协议常量查询；构建期表常量见 lineupTables.generated）
// ──────────────────────────────────────────────

/** 是否随机精灵位（`baseConfId ∈ [10000, 10100)` 哨兵区）。 */
export async function isRandomPet(baseConfId: number): Promise<boolean> {
  return (await wasm()).lineup_is_random_pet!(baseConfId);
}

/** 随机精灵指定属性（英文枚举名）；非随机位或占位 `unit_type` → null。 */
export async function randomPetRandomType(baseConfId: number): Promise<string | null> {
  return orNull((await wasm()).lineup_random_pet_random_type!(baseConfId));
}

/** 随机精灵 `baseConfId` 基准（运行期核对；构建期常量为 `RANDOM_PET_BASE`）。 */
export async function randomPetBase(): Promise<number> {
  return (await wasm()).lineup_random_pet_base!();
}

/** 随机技能哨兵 `game_skill_id`（运行期核对；构建期常量为 `RANDOM_SKILL_GAME_ID`）。 */
export async function randomSkillGameId(): Promise<number> {
  return (await wasm()).lineup_random_skill_game_id!();
}

/** 随机精灵个体资质哨兵（运行期核对；构建期常量为 `RANDOM_IV_SENTINEL`）。 */
export async function randomIvSentinel(): Promise<number> {
  return (await wasm()).lineup_random_iv_sentinel!();
}

/**
 * 运行期表数据（原始表行 JSON；供调试 / 兜底核对 generated TS 是否与引擎一致）。
 *
 * 注意：**不是**构建期 dump 的同形产物（后者含派生映射，供生成器与陈旧闸门用）；
 * 生成物陈旧判定以 `tools/check_lineup_tables_fresh.py` 为准。
 */
export async function lineupTablesJson(): Promise<string> {
  return (await wasm()).lineup_tables_json!();
}
