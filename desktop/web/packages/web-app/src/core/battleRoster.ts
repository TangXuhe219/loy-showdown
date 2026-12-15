/**
 * 对局双方阵容「已知信息」读取器（2026-11-27）。
 *
 * 用途：回放 / 详情页展示「这一局双方各自带的是什么」——名字 + 性格 + 血脉 + 技能 + 特性，
 * 并**逐槽标注这些字段的来源**（带入队配置 / 协议观测 / 只有名字）。
 *
 * 为什么需要单独一层：现有 `battleHistory.ts::slotsFromLocalSnapshot` 只取
 * `name/formName/isRandom`（用于头像行），把快照里**本来就有**的
 * `nature_name` / `bloodline_*` / `trait_name` / `skills[]` 全丢了。
 * 本模块是全键读取版，展示层只消费它（L1-016：读取口径单点，不各页各写一份）。
 *
 * 口径（L1-019）：
 * - **未知整键省略 → 展示「未采集」，不推断、不兜底**；
 * - 快照里的字段丰度因来源不同：助手实战局带协议 extras（性格/血脉），
 *   本地 AI 局是 wasm 全量快照（性格/血脉/特性/技能俱全），
 *   AI 种子队天生无性格/血脉（`aiBattleSeed`）⇒ 这些只能显示「未采集」；
 * - 随机位：真实形态在 `random_slots`，`pets[]` 里是占位 ⇒ 与既有读取器同口径叠加。
 */

import { cleanName, placeSlot, safeSlotIndex, TEAM_SLOTS } from './battleHistory';

/// 该槽字段的来源（粗标，够展示用；细分到单字段由协议 payload 的 `sources[]` 承担）。
export type RosterProvenance =
  /// 带入队 / wasm 全量快照：性格、血脉通常都有。
  | 'team_config'
  /// 协议观测累积（助手结算 extras）：常见特性/技能，性格血脉可能缺。
  | 'protocol'
  /// 只有名字（AI 种子队 / 旧记录）。
  | 'name_only';

export interface RosterSlot {
  /// 0..5 槽序（`null` 时由调用方按出现序落位，此处恒有值）。
  slotIndex: number;
  name: string | null;
  formName: string | null;
  isRandom: boolean;
  /// 性格全名（如「聪明 魔攻+ 物攻-」或仅「聪明」）；未知 = null。
  natureName: string | null;
  /// `'type'` | `'leader'`（快照口径）；未知 = null。
  bloodlineType: string | null;
  bloodlineElement: string | null;
  traitName: string | null;
  /// 已观测/已携带技能名（有序；空数组 = 未采集）。
  skillNames: string[];
  /// 技能 id（**云端 `myTeamConfig` 只有 id 没有名字**；名字待前端映射，缺失时 UI 显数量）。
  skillIds?: number[];
  provenance: RosterProvenance;
}

/** 该槽是否有值得一提的配置（决定 UI 是否渲染字段行）。 */
export function hasRosterDetails(slot: RosterSlot | null): boolean {
  if (!slot) return false;
  return (
    slot.natureName != null ||
    slot.bloodlineType != null ||
    slot.traitName != null ||
    slot.skillNames.length > 0 ||
    (slot.skillIds?.length ?? 0) > 0
  );
}

function str(v: unknown): string | null {
  const s = typeof v === 'string' ? v.replace(/[\u200b-\u200d\ufeff]/g, '').trim() : '';
  return s ? s : null;
}

/// 快照技能项：`[{name}]` 或 `string[]` 两种历史形态都收（`minimalPetFromForm` 写前者）。
function skillNamesOf(v: unknown): string[] {
  if (!Array.isArray(v)) return [];
  const out: string[] = [];
  for (const item of v) {
    const name =
      typeof item === 'string'
        ? str(item)
        : item && typeof item === 'object'
          ? str((item as Record<string, unknown>).name)
          : null;
    if (name) out.push(name);
  }
  return out;
}

function provenanceOf(slot: Omit<RosterSlot, 'provenance' | 'slotIndex'>): RosterProvenance {
  if (slot.natureName != null || slot.bloodlineType != null) return 'team_config';
  if (slot.traitName != null || slot.skillNames.length > 0) return 'protocol';
  return 'name_only';
}
/**
 * 本机阵容快照 JSON → 6 槽富视图。
 *
 * 兼容三种历史形态（与 `slotsFromLocalSnapshot` 一致）：
 * - `{pets:[{name, form_name, slot_index?, is_random?, nature_name?, bloodline_*, trait_name?, skills?}]}`
 * - `{slots:[{pet:{...}}]}`
 * - 顶层 `random_slots[]`（随机位真实形态，按 `slot_index` 叠回）
 *
 * 解析失败 / 空快照 ⇒ 全空 6 槽（不猜）。
 */
export function richSlotsFromSnapshot(
  snapshotJson: string | undefined | null,
): Array<RosterSlot | null> {
  const slots: Array<RosterSlot | null> = Array.from({ length: TEAM_SLOTS }, () => null);
  if (!snapshotJson) return slots;
  let decoded: Record<string, unknown>;
  try {
    const parsed = JSON.parse(snapshotJson) as unknown;
    if (!parsed || typeof parsed !== 'object') return slots;
    decoded = parsed as Record<string, unknown>;
  } catch {
    return slots;
  }

  const rawPets: unknown[] = Array.isArray(decoded.pets)
    ? (decoded.pets as unknown[])
    : Array.isArray(decoded.slots)
      ? (decoded.slots as unknown[]).map((s) =>
          s && typeof s === 'object' ? (s as Record<string, unknown>).pet : null,
        )
      : [];

  for (const raw of rawPets) {
    if (!raw || typeof raw !== 'object') continue;
    const p = raw as Record<string, unknown>;
    const name = cleanName(p.name);
    if (!name) continue; // 名字是唯一必要锚（与既有读取器同口径）
    const base = {
      name,
      formName: str(p.form_name),
      isRandom: p.is_random === true,
      natureName: str(p.nature_name),
      bloodlineType: str(p.bloodline_type),
      bloodlineElement: str(p.bloodline_element),
      traitName: str(p.trait_name),
      skillNames: skillNamesOf(p.skills),
    };
    placeSlot(slots, safeSlotIndex(p.slot_index), {
      slotIndex: 0, // 落位后回填
      ...base,
      provenance: provenanceOf(base),
    });
  }

  // 随机位：真实形态覆盖占位（`is_random` 标记保留）。
  const randomSlots: unknown[] = Array.isArray(decoded.random_slots)
    ? (decoded.random_slots as unknown[])
    : [];
  for (const raw of randomSlots) {
    if (!raw || typeof raw !== 'object') continue;
    const r = raw as Record<string, unknown>;
    const name = cleanName(r.name);
    const idx = safeSlotIndex(r.slot_index);
    if (!name || idx === null) continue;
    const prev = slots[idx];
    slots[idx] = {
      slotIndex: idx,
      name,
      formName: str(r.form_name),
      isRandom: true,
      // 随机位只替换形态，配置字段沿用原占位（若有）。
      natureName: prev?.natureName ?? null,
      bloodlineType: prev?.bloodlineType ?? null,
      bloodlineElement: prev?.bloodlineElement ?? null,
      traitName: prev?.traitName ?? null,
      skillNames: prev?.skillNames ?? [],
      provenance: prev?.provenance ?? 'name_only',
    };
  }

  // 回填 slotIndex（placeSlot 落位后才知道真实槽号）。
  slots.forEach((s, i) => {
    if (s) s.slotIndex = i;
  });
  return slots;
}

/** 6 槽里是否存在任何配置字段（全是对手名-only 时 UI 可只渲染头像行，不铺空字段）。 */
export function anyRosterDetails(slots: Array<RosterSlot | null>): boolean {
  return slots.some((s) => hasRosterDetails(s));
}

// ── 云端对局记录（payload lineup）→ 6 槽（ADR-419 云端分支） ────────────────
//
// 服务端详情读面回的 `lineup` 块（ADR-405 D5 落下的三块，服务端只裁剪不解释）。
// **对齐口径（已登记近似，见 ADR-419 §6）**：
// - 我方：`myTeamConfig` 无显式槽序 ⇒ 按数组序配 `pets` 我方侧（按协议 slot 升序）；
// - 敌方：`adversaryObserved.slot` 自 2026-12-15 起 = 按 clusterId 定槽后的名单槽号（与 `pets`
//   敌方侧按协议 slot 升序对齐）；旧上传记录（此前）曾为揭示序数组下标 ⇒ **仍按名字匹配**
//   `pets` 敌方侧的 `petName`，匹配不到则该槽只有名字（新旧记录统一口径）。

export interface CloudLineupPayload {
  myTeamConfig?: Array<{ formUid?: string; nature?: string | null; skillIds?: number[] }> | null;
  adversaryObserved?: Array<{
    slot?: number | null;
    name?: string | null;
    natureName?: string | null;
    bloodlineType?: string | null;
    bloodlineElement?: string | null;
    skillNames?: string[] | null;
    sources?: string[] | null;
  }> | null;
  resonanceMagic?: string | null;
}

/// 云端 pets[] 投影（服务端 `project_record_roster` 已映射名字；这里只取需要的键）。
export interface CloudPetRow {
  side: string;
  /// 侧内槽序 0..5；簇号异常 = null（服务端投影口径）。
  slot: number | null;
  petName?: string | null;
  formName?: string | null;
  isRandom?: boolean;
}

export interface CloudRoster {
  my: Array<RosterSlot | null>;
  opp: Array<RosterSlot | null>;
  /// 我方共鸣魔法名（载荷有才给）。
  resonanceMagic: string | null;
}

function emptySlots(): Array<RosterSlot | null> {
  return Array.from({ length: TEAM_SLOTS }, () => null);
}

export function rosterFromCloudLineup(
  pets: CloudPetRow[] | undefined | null,
  lineup: CloudLineupPayload | undefined | null,
): CloudRoster {
  const my = emptySlots();
  const opp = emptySlots();
  const resonanceMagic = str(lineup?.resonanceMagic);

  const myPets = (pets ?? [])
    .filter((p) => p.side === 'my')
    .sort((a, b) => (a.slot ?? 99) - (b.slot ?? 99))
    .slice(0, TEAM_SLOTS);
  const oppPets = (pets ?? [])
    .filter((p) => p.side === 'enemy')
    .sort((a, b) => (a.slot ?? 99) - (b.slot ?? 99))
    .slice(0, TEAM_SLOTS);

  // 我方：按数组序配 myTeamConfig。
  const cfg = lineup?.myTeamConfig ?? [];
  myPets.forEach((p, i) => {
    const c = cfg[i];
    const natureName = str(c?.nature);
    const skillIds = Array.isArray(c?.skillIds) ? c!.skillIds! : [];
    const base = {
      slotIndex: i,
      name: str(p.petName),
      formName: str(p.formName),
      isRandom: p.isRandom === true,
      natureName,
      bloodlineType: null,
      bloodlineElement: null,
      traitName: null,
      skillNames: [] as string[],
      skillIds,
    };
    my[i] = {
      ...base,
      provenance: natureName != null || skillIds.length > 0 ? 'team_config' : 'name_only',
    };
  });

  // 敌方：按名字匹配 adversaryObserved（旧记录 slot 为数组下标；新记录为簇定槽号，统一按名匹配）。
  const obs = lineup?.adversaryObserved ?? [];
  const byName = new Map<string, (typeof obs)[number]>();
  for (const o of obs) {
    const n = str(o.name);
    if (n) byName.set(n, o);
  }
  oppPets.forEach((p, i) => {
    const name = str(p.petName);
    const o = name ? byName.get(name) : undefined;
    const natureName = str(o?.natureName);
    const bloodlineType = str(o?.bloodlineType);
    const skillNames = Array.isArray(o?.skillNames)
      ? o!.skillNames!.map((s) => str(s)).filter((s): s is string => Boolean(s))
      : [];
    opp[i] = {
      slotIndex: i,
      name,
      formName: str(p.formName),
      isRandom: p.isRandom === true,
      natureName,
      bloodlineType,
      bloodlineElement: str(o?.bloodlineElement),
      traitName: null,
      skillNames,
      provenance:
        natureName != null || bloodlineType != null
          ? 'protocol'
          : skillNames.length > 0
            ? 'protocol'
            : 'name_only',
    };
  });

  // 敌方上只在 pets 缺席时（旧记录）用 adversaryObserved 自身落位兜底。
  if (oppPets.length === 0 && obs.length > 0) {
    obs.forEach((o, i) => {
      if (i >= TEAM_SLOTS) return;
      const name = str(o.name);
      const natureName = str(o.natureName);
      const bloodlineType = str(o.bloodlineType);
      const skillNames = Array.isArray(o.skillNames)
        ? o.skillNames.map((s) => str(s)).filter((s): s is string => Boolean(s))
        : [];
      opp[i] = {
        slotIndex: i,
        name,
        formName: null,
        isRandom: false,
        natureName,
        bloodlineType,
        bloodlineElement: str(o.bloodlineElement),
        traitName: null,
        skillNames,
        provenance: 'protocol',
      };
    });
  }

  return { my, opp, resonanceMagic };
}
