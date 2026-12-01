/**
 * B 面板技能条装配·主窗适配层（ADR-404 G+H，用户 2026-11-25 拍板）。
 *
 * 职责：把四路真实数据整理成 `morphRandomCandidates`（零依赖纯函数）的输入，并把结果交给镜像 DTO：
 * - **协议**：逐只携带面（`protocolCarriedSkillsByPetBySide`，≥2 技才算面）/ 簇技能池（携带 ∪ 施放观测）；
 * - **图鉴**：物种学习面 + 技能规格（候选技能不在携带面里，连击 / 应对等判定字段必须按技能真源填全）；
 * - **使用率**：物种 PVP 携带样本数（未揭示来源的候选按它排序、截断）；
 * - **引擎**：wasm「若 X 对 Y 使用技能 S」预估 + 愿力冲击「威胁最高」。
 *
 * 口径（谁进候选、怎么排、截几条）全部在 `morphRandomCandidates`，本文件**不含口径、不含名单**（L1-016 / L1-018）。
 *
 * ## 实际效果
 * - **随机技格**：出击精灵的已知面（协议携带 ∪ 施放观测 ∪ 推断面）里有变形技才有；预估对象 = 对侧
 *   **当前选中的精灵**（浮窗钉选场下精灵时主窗已持有钉选槽，随 DTO 重建一并算，不需要二次请求）。
 * - **敌方愿力格**：双方精灵位已知即产出（恒占一格）；不读取敌方隐藏血脉——引擎对全属性各算一遍取最高。
 * - 图鉴 / 使用率索引**异步装载一次**：未就绪时只有协议确证面的候选能参与（结果如实标 `partial` /
 *   `no_candidates`），就绪后下一次 DTO 重建自动生效；不回退自备数据（L1-019）。
 * - 结果按「快照对象 × 选中精灵位 × 索引是否就绪」缓存：同一快照重复重建（协议帧密集时）不重算。
 */

import { isLeaderForm, loadPetCatalog, normalizeNameForLookup, type PetFormEntry } from '@web/data/petCatalog';
import { diagLog } from './assistantCapture';
import { loadSkillCatalog, type SkillEntry } from '@web/data/skillCatalog';
import {
  getFormTrainingRef,
  loadTrainingReferenceCached,
  type TrainingReferenceData,
} from '@web/data/trainingReference';
import {
  battleDevotionRelatedNames,
  battlePreviewSkillsAgainst,
  battlePreviewWishThreat,
  battleSkillBoard,
  type BattleSnapshot,
  type DevotionConsumerRule,
} from '@web/wasm/battleCore';
import { skillEntryToSnapSkill } from '@web/core/teamToWasm';
import {
  canonSkillName,
  protocolCarriedSkillsByPetBySide,
  protocolSkillsByPetBySide,
  resolveSpeciesName,
  type ProtocolSkill,
} from './protocolTruthFeed';
import {
  buildRandomSkillDto,
  buildWishThreatDto,
  type RandomSkillDto,
  type StripDeps,
  type StripLearnsetItem,
  type StripPetInput,
  type StripSide,
  type StripSideInput,
  type WishThreatDto,
} from './morphRandomCandidates';

/** 两侧「当前选中精灵」的引擎下标（浮窗钉选场下精灵 ⇒ 该槽；跟随场上 ⇒ 出战位；<0 = 未知）。 */
export interface StripFocus {
  my: number;
  enemy: number;
}

/**
 * ★ 2026-11-26（实机「我方伤害没呈现」「点后备精灵虫群伤害没变化」）：**选中对**的技能预估。
 *
 * 旧链路只算引擎**当前出战**那只（`preview_skill_damages`）：浮窗选中的精灵 ≠ 引擎当前时
 * （T1 协议未定出战、或用户点场下精灵看「若换上」），板行的名字对不上预估行 ⇒ 全「—」；
 * 点敌方后备精灵也不会换受击对象。本结构用引擎 `skills_against`（双方可在场下、入场特性按
 * 切换模拟）对「选中的攻方 × 选中的受方」逐技演算，且**与板行同序**（按 slot 升序）——
 * 消费端按**下标**对齐，免疫板行显示名与引擎名分叉（如 7130330 协议旧名「虫蛊」/ 引擎「振翅」）。
 */
export interface SelectionPreviewRow {
  /** 板上该行的技能 id（消费端用它做下标对齐后的安全校验）。 */
  skillId: number;
  /** 技能显示名（图鉴正名；**不保证**与板行显示名逐字一致，见上）。 */
  name: string;
  damage: number;
  hp_percent: number;
  counter_damage: number;
  counter_hp_percent: number;
  counter_capable: boolean;
  hit_count: number;
}

export interface SelectionPreview {
  /** 实际参与预估的引擎下标（<0 = 未知 ⇒ state = unavailable）。 */
  attackerIdx: number;
  targetIdx: number;
  attackerName: string;
  targetName: string;
  state: 'ok' | 'partial' | 'unavailable';
  /** 引擎 / 包装层原因码（unavailable 时）。 */
  reason?: string;
  /** 与板行**同序**（按 slot 升序）：第 i 行 ↔ 板上第 i 行。 */
  rows: SelectionPreviewRow[];
}

export interface SkillStripExtras {
  /** 我方随机技格（该精灵无变形技 ⇒ null，不占格）。 */
  myRandom: RandomSkillDto | null;
  /** 敌方随机技格（同上）。 */
  enemyRandom: RandomSkillDto | null;
  /** 敌方愿力冲击「威胁最高」格（任一侧精灵位未知 ⇒ null）。 */
  enemyWishThreat: WishThreatDto | null;
  /** 引擎导出的「受奉献加成技能」规则（引擎未就绪 / 旧包缺导出 ⇒ null，界面不做奉献标注）。 */
  devotionConsumers: DevotionConsumerRule[] | null;
  /** 我方技能板（选中攻方）对选中受方的逐技预估（板行按 slot 升序对齐）。 */
  mySelection: SelectionPreview;
  /** 敌方技能板（选中攻方）对选中受方的逐技预估。 */
  enemySelection: SelectionPreview;
}

interface StripIndex {
  /** 归一物种名 → 家族内各形态（图鉴顺序）。 */
  formsByPetName: Map<string, PetFormEntry[]>;
  skillsById: Map<number, SkillEntry>;
  /** ADR-439 D4-②：正名 → 技能（板行 `skillId` 可能是技能名而非数字 id 时的兜底索引）。 */
  skillsByName: Map<string, SkillEntry>;
  training: TrainingReferenceData | null;
}

let stripIndex: StripIndex | null = null;
let stripIndexLoading = false;
let stripIndexRetryAt = 0;

/** 触发索引装载（幂等；失败 30 秒后允许重试，避免每帧重试刷屏）。 */
let lastSelectionSig = '';

function ensureStripIndex(): void {
  if (stripIndex || stripIndexLoading || Date.now() < stripIndexRetryAt) return;
  stripIndexLoading = true;
  void (async () => {
    try {
      /**
       * ★ 2026-11-28（用户「大部分时候还是 —」定因之一）：旧实现 `Promise.all` 把三个
       * 加载绑死——**训练参考**（使用率先验）任一失败 ⇒ 整个索引失败 ⇒ 图鉴不可用 ⇒
       * 「选中对逐技预估」全 `catalog_unavailable` ⇒ 技能格大面积 `—`。
       * 训练参考只服务候选排序（可选），伤害预估只要图鉴技能表。改 `allSettled` 分级：
       * 训练失败降级为空；技能表失败才重试。
       */
      const [catalogR, skillsR, trainingR] = await Promise.allSettled([
        loadPetCatalog(),
        loadSkillCatalog(),
        loadTrainingReferenceCached(),
      ]);
      const catalog = catalogR.status === 'fulfilled' ? catalogR.value : [];
      const skills = skillsR.status === 'fulfilled' ? skillsR.value : [];
      const training = trainingR.status === 'fulfilled' ? trainingR.value : null;
      if (skills.length === 0) {
        throw new Error(`技能表不可用：${skillsR.status === 'rejected' ? String(skillsR.reason) : '空'}`);
      }
      if (catalogR.status === 'rejected' || trainingR.status === 'rejected') {
        diagLog(
          'skill-panel',
          `技能条索引部分降级（${catalogR.status === 'rejected' ? '图鉴失败 ' : ''}${
            trainingR.status === 'rejected' ? '训练参考失败' : ''
          }）——伤害预估仍可用；候选排序按降级口径`,
        );
      }
      const formsByPetName = new Map<string, PetFormEntry[]>();
      for (const family of catalog) {
        for (const form of family.forms ?? []) {
          const key = normalizeNameForLookup(form.petName ?? '');
          if (!key) continue;
          const list = formsByPetName.get(key);
          if (list) list.push(form);
          else formsByPetName.set(key, [form]);
        }
      }
      stripIndex = {
        formsByPetName,
        skillsById: new Map(skills.map((s) => [s.id, s] as const)),
        // ADR-439 D4-②：按正名建索引（同名取首个；图鉴内正名唯一，重名属数据债）。
        skillsByName: new Map(
          skills.filter((s) => !!s.name).map((s) => [canonSkillName(s.name), s] as const),
        ),
        training:
          training ?? {
            // ★ 2026-11-28 热修：必须是**合法空形状**——`getFormTrainingRef` 会读
            // `data.forms[...]`；旧写法 `{}` 在训练参考加载失败时抛 TypeError，而它位于
            // `buildRandomSkillDto`（每侧每帧）⇒ 整个 strip 装配崩 ⇒ 面板 DTO 停止更新
            //（实机表现：敌我技能面/预估全空 + 旧数据残留重复）。缺失只影响候选排序。
            schema_version: 0,
            generated_at: '',
            source: {},
            labels: {},
            forms: {},
            by_form_uid: {},
            by_pet_name: {},
          },
      };
    } catch {
      stripIndexRetryAt = Date.now() + 30_000;
    } finally {
      stripIndexLoading = false;
    }
  })();
}

/**
 * 一次装配内的「显示名 → 图鉴条目」解析表。
 *
 * 协议面与学习面都按**技能 id** 取图鉴条目、再用同一个函数取显示名 ⇒ 同一技能两条路得到同一个名字，
 * 候选去重才成立；引擎规格也只从图鉴条目出（`skillEntryToSnapSkill` 单点，与带入配置同一构造链）。
 */
class SkillResolver {
  private readonly byName = new Map<string, SkillEntry>();

  constructor(private readonly skillsById: Map<number, SkillEntry>) {}

  /** 按技能 id 登记；返回显示名（正名）。图鉴无此条目 ⇒ null（无法判定攻防，也没有引擎规格）。 */
  register(id: number | null | undefined): string | null {
    const entry = id != null ? this.skillsById.get(id) : undefined;
    if (!entry?.name) return null;
    const display = canonSkillName(entry.name);
    if (display) this.byName.set(display, entry);
    return display || null;
  }

  metaOf = (name: string) => {
    const entry = this.byName.get(name);
    return entry ? { power: entry.power ?? 0, type: entry.type, category: entry.category } : undefined;
  };

  snapOf = (name: string) => {
    const entry = this.byName.get(name);
    return entry ? (skillEntryToSnapSkill(entry) as unknown as object) : undefined;
  };
}

interface StripTables {
  carried: Record<StripSide, Record<string, ProtocolSkill[]>>;
  pools: Record<StripSide, Record<string, ProtocolSkill[]>>;
}

/** 引擎精灵名 → 图鉴形态（物种桥优先；同名多形态取首个非首领化形态——学习面按常规形态）。 */
function formOfPet(index: StripIndex, engineName: string): PetFormEntry | null {
  for (const raw of [resolveSpeciesName(engineName), engineName]) {
    const key = normalizeNameForLookup(raw ?? '');
    const forms = key ? index.formsByPetName.get(key) : undefined;
    if (forms && forms.length > 0) {
      return forms.find((f) => !isLeaderForm(f)) ?? forms[0];
    }
  }
  return null;
}

/** 物种的学习面攻击技（带 PVP 使用次数；索引未就绪 / 图鉴未命中 ⇒ 空数组）。 */
function learnsetOf(index: StripIndex, resolver: SkillResolver, engineName: string): StripLearnsetItem[] {
  const form = formOfPet(index, engineName);
  const links = form?.skills ?? [];
  if (!form || links.length === 0) return [];
  const usage = getFormTrainingRef(index.training, form)?.scenes?.pvp?.skills ?? [];
  const countById = new Map(usage.map((u) => [u.id, u.count] as const));
  const out: StripLearnsetItem[] = [];
  for (const link of links) {
    const entry = index.skillsById.get(link.skillId);
    const isAttack = entry?.category === 'physical' || entry?.category === 'magical';
    if (!entry?.name || !isAttack || entry.power == null || entry.power <= 0) continue;
    const display = resolver.register(link.skillId);
    if (!display) continue;
    out.push({
      name: display,
      power: entry.power,
      type: entry.type,
      category: entry.category,
      usage: countById.get(link.skillId) ?? 0,
    });
  }
  return out;
}

function petInputOf(
  side: StripSide,
  pet: { name?: string; skills?: Array<{ name?: string }> } | undefined,
  tables: StripTables,
  index: StripIndex | null,
  resolver: SkillResolver,
): StripPetInput {
  const name = typeof pet?.name === 'string' ? pet.name : '';
  if (!name || name.startsWith('未知精灵')) return { name };

  const faceOf = (table: Record<string, ProtocolSkill[]>): ProtocolSkill[] | undefined => {
    for (const key of [name, resolveSpeciesName(name)]) {
      const face = key ? table[key] : undefined;
      if (face && face.length > 0) return face;
    }
    return undefined;
  };
  // 协议确证携带：只登记图鉴有条目的（显示名 = 正名），图鉴缺条目的在此自然丢弃。
  const face = faceOf(tables.carried[side]);
  const confirmed = face
    ? [...new Set(face.map((ps) => resolver.register(ps.id)).filter((n): n is string => !!n))]
    : [];
  // 簇技能池（携带 ∪ 施放观测）：原始名直接参与「变形技识别」与排除集（事实）。
  const pool = faceOf(tables.pools[side]);
  const observed = pool
    ? [...new Set(pool.map((ps) => ps.name).filter((n): n is string => !!n))]
    : [];
  // 推断面（使用率先验 / 引擎预填）：只用于识别变形技。
  const inferred = (pet?.skills ?? [])
    .map((s) => canonSkillName(s?.name ?? ''))
    .filter((n): n is string => !!n);
  const learnset = index ? learnsetOf(index, resolver, name) : undefined;
  return {
    name,
    confirmedSkills: confirmed,
    observedSkills: observed,
    inferredSkills: inferred,
    ...(learnset ? { learnset } : {}),
  };
}

// 结果缓存：键 = 两侧选中位 × 索引是否就绪 × 协议技能表指纹（同一份输入不重算）。
const stripCache = new WeakMap<BattleSnapshot, Map<string, SkillStripExtras>>();

let devotionConsumersCache: DevotionConsumerRule[] | null = null;
/** 引擎导出的「受奉献加成技能」规则（每层威力 / 连击 / 能耗）；规则静态，取到一次即缓存。 */
function devotionConsumers(): DevotionConsumerRule[] | null {
  if (devotionConsumersCache) return devotionConsumersCache;
  const names = battleDevotionRelatedNames();
  if (!names) return null;
  devotionConsumersCache = names.consumers;
  return devotionConsumersCache;
}

/**
 * 选中对（攻方 × 受方）的逐技预估（板行同序）。
 *
 * 数据源：攻方的**板行**（`battle_skill_board`，与浮窗显示同一份）→ 技能 id → 图鉴条目 →
 * `skillEntryToSnapSkill`（判定字段按技能真源填全）→ 引擎 `skills_against`。
 * 有技能缺图鉴条目 / 引擎拒算 ⇒ 如实标 `partial` / `unavailable`（不编数字）。
 */
function buildSelectionPreview(
  side: StripSide,
  snap: BattleSnapshot,
  focus: StripFocus,
  index: StripIndex | null,
): SelectionPreview {
  const attackerIdx = focus[side];
  const targetIdx = focus[side === 'my' ? 'enemy' : 'my'];
  const empty = (reason: string): SelectionPreview => ({
    attackerIdx,
    targetIdx,
    attackerName: '',
    targetName: '',
    state: 'unavailable',
    reason,
    rows: [],
  });
  if (attackerIdx < 0 || targetIdx < 0) return empty('no_pet');
  if (!index) return empty('catalog_unavailable');

  const homeIdx = typeof snap.home_side_idx === 'number' ? snap.home_side_idx : 0;
  const engineSide = (s: StripSide): number => (s === 'my' ? homeIdx : 1 - homeIdx);
  const attackerName =
    snap.sides[engineSide(side)]?.pets?.[attackerIdx]?.name ?? '';
  const targetName =
    snap.sides[engineSide(side === 'my' ? 'enemy' : 'my')]?.pets?.[targetIdx]?.name ?? '';

  // 板行（与浮窗同一份 Rust skill_board）：按 slot 升序 = 浮窗渲染序。
  const boardRaw = battleSkillBoard(side, attackerIdx);
  let rows: Array<{ skillId: number; name: string }> = [];
  if (boardRaw) {
    try {
      const parsed = JSON.parse(boardRaw) as {
        skills?: Array<{ slot?: unknown; skillId?: unknown; name?: unknown }>;
      };
      rows = (parsed.skills ?? [])
        .slice()
        .sort((a, b) => Number(a.slot ?? 0) - Number(b.slot ?? 0))
        .map((r) => {
          // ★ ADR-439 D4-②（2026-12-01 定因）：板行 `skill_id` 来自 `BattleSkillSpec.id`，
          // 而快照构造把它设成**技能名**（snapshot.rs `to_skill_spec`）⇒ `Number("热砂")=NaN`
          // ⇒ 整面 `no_catalog_entries`。改为：数字 id 优先，失败按板行 name 查图鉴（正名比对）。
          const rawId = Number(r.skillId);
          const byId = Number.isFinite(rawId) && rawId > 0 ? index.skillsById.get(rawId) : undefined;
          const byName =
            typeof r.name === 'string' && r.name
              ? index.skillsByName.get(canonSkillName(r.name))
              : undefined;
          const entry = byId ?? byName;
          return { skillId: entry ? entry.id : 0, name: entry ? canonSkillName(entry.name) : '' };
        });
    } catch {
      return empty('board_parse_error');
    }
  }
  if (rows.length === 0) return empty('no_board');

  const snaps: object[] = [];
  const kept: Array<{ skillId: number; name: string }> = [];
  let missing = 0;
  for (const r of rows) {
    const entry = r.skillId > 0 ? index.skillsById.get(r.skillId) : undefined;
    if (!entry) {
      missing += 1;
      continue;
    }
    snaps.push(skillEntryToSnapSkill(entry) as unknown as object);
    kept.push({ skillId: r.skillId, name: canonSkillName(entry.name) });
  }
  if (snaps.length === 0) return { ...empty('no_catalog_entries'), attackerName, targetName };

  const result = battlePreviewSkillsAgainst(side, attackerIdx, targetIdx, snaps);
  if (!result.ok) {
    return { ...empty(result.reason ?? 'engine_rejected'), attackerName, targetName };
  }
  const out: SelectionPreviewRow[] = [];
  result.rows.forEach((row, i) => {
    const k = kept[i];
    if (!k) return;
    out.push({
      skillId: k.skillId,
      name: k.name,
      damage: row.damage,
      hp_percent: row.hp_percent,
      counter_damage: row.counter_damage,
      counter_hp_percent: row.counter_hp_percent,
      counter_capable: row.counter_capable,
      hit_count: row.hit_count,
    });
  });
  return {
    attackerIdx,
    targetIdx,
    attackerName,
    targetName,
    state: missing > 0 || out.length < rows.length ? 'partial' : 'ok',
    rows: out,
  };
}

/**
 * 技能条附加数据（随机技格 / 敌方愿力威胁格 / 奉献消费方规则 / 选中对逐技预估）。
 *
 * @param snap    当前引擎快照（两侧精灵列表与推断技能面的来源）
 * @param focus   两侧「当前选中精灵」的引擎下标——预估对象与出击者都按它取
 */
export function computeSkillStrip(snap: BattleSnapshot, focus: StripFocus): SkillStripExtras {
  ensureStripIndex();
  const index = stripIndex;
  const homeIdx = typeof snap.home_side_idx === 'number' ? snap.home_side_idx : 0;
  const engineSideIdx = (side: StripSide): number => (side === 'my' ? homeIdx : 1 - homeIdx);
  const tables: StripTables = {
    carried: protocolCarriedSkillsByPetBySide(),
    pools: protocolSkillsByPetBySide(),
  };
  // 缓存键除「选中位 × 索引就绪」外还要含协议技能表的指纹：同一快照对象存活期间，
  // 协议帧仍可能新揭示某只精灵的携带面 / 施放（引擎状态没变、快照不换）——不带指纹会一直
  // 命中旧结果，随机格停在「无候选」。指纹取**技能 id 的滚动哈希**而不是条数：变形槽每回合
  // 原地换成另一个技能时条数不变，只数条数会误判「没变」。
  const tableSig = (table: Record<string, ProtocolSkill[]>): string =>
    Object.keys(table)
      .sort()
      .map((k) => {
        const ids = table[k] ?? [];
        let h = 7;
        for (const s of ids) h = (Math.imul(h, 31) + s.id) >>> 0;
        return `${k}=${ids.length}:${h}`;
      })
      .join(',');
  const protoSig = (['my', 'enemy'] as const)
    .map((side) => `${side}${tableSig(tables.carried[side])}|${tableSig(tables.pools[side])}`)
    .join('#');
  const cacheKey = `${focus.my}|${focus.enemy}|${index ? 1 : 0}|${protoSig}`;
  const perSnap = stripCache.get(snap) ?? new Map<string, SkillStripExtras>();
  const cached = perSnap.get(cacheKey);
  if (cached) return cached;

  const resolver = new SkillResolver(index?.skillsById ?? new Map<number, SkillEntry>());
  const sideInput = (side: StripSide): StripSideInput => ({
    side,
    activeIdx: focus[side],
    pets: (snap.sides[engineSideIdx(side)]?.pets ?? []).map((p) =>
      petInputOf(side, p, tables, index, resolver),
    ),
  });
  const my = sideInput('my');
  const enemy = sideInput('enemy');
  const deps: StripDeps = {
    metaOf: resolver.metaOf,
    snapSkillOf: resolver.snapOf,
    previewSkills: (side, attackerIdx, defenderIdx, skills) =>
      battlePreviewSkillsAgainst(side, attackerIdx, defenderIdx, skills),
    previewWishThreat: (side, attackerIdx, defenderIdx) =>
      battlePreviewWishThreat(side, attackerIdx, defenderIdx),
  };

  /**
   * ★ 2026-11-28 热修（用户「双方都没有伤害预估/没有可能携带技能」）：**装配失败不得掀掉整个面板**。
   *
   * `computeSkillStrip` 的任何一步异常（历史上：训练参考空形状 `{}` 让 `getFormTrainingRef`
   * 抛 TypeError）都会让 `snapshotToMirrorJson` 抛错 ⇒ DTO 不再更新 ⇒ 浮窗停在旧数据上
   *（表现成「敌方重复/候选不见/满屏横线」）。这里按块降级：坏块置空 + 留痕，其余照常产出。
   */
  const safe = <T,>(label: string, fn: () => T, fallback: T): T => {
    try {
      return fn();
    } catch (e) {
      diagLog('skill-panel', `装配失败[${label}] ⇒ 该块降级为空：${e instanceof Error ? e.message : String(e)}`);
      return fallback;
    }
  };
  const emptySelection = (): SelectionPreview => ({
    attackerIdx: -1,
    targetIdx: -1,
    attackerName: '',
    targetName: '',
    state: 'unavailable',
    reason: 'assembly_error',
    rows: [],
  });
  const extras: SkillStripExtras = {
    // 我方出击 ⇒ 对敌方选中精灵；敌方出击 ⇒ 对我方选中精灵。
    myRandom: safe('myRandom', () => buildRandomSkillDto(my, enemy, deps), null),
    enemyRandom: safe('enemyRandom', () => buildRandomSkillDto(enemy, my, deps), null),
    enemyWishThreat: safe('enemyWishThreat', () => buildWishThreatDto(enemy, my, deps), null),
    devotionConsumers: safe('devotionConsumers', () => devotionConsumers(), null),
    // ★ 2026-11-26：选中对的逐技预估（板行同序）——修「选中精灵 ≠ 引擎当前时伤害全 —」与
    // 「点后备精灵伤害不跟随」。
    mySelection: safe('mySelection', () => buildSelectionPreview('my', snap, focus, index), emptySelection()),
    enemySelection: safe('enemySelection', () => buildSelectionPreview('enemy', snap, focus, index), emptySelection()),
  };
  // ★ 2026-11-28（用户「大部分时候还是 —」取证）：选中对预估的状态变化必须留痕——
  // 拒绝原因（no_pet/catalog_unavailable/no_board/engine_rejected）与行数是「为什么没数字」
  // 的唯一直接证据；内容不变不刷屏。
  {
    const sig = (label: string, sel: SelectionPreview): string =>
      `${label}:${sel.state}/${sel.reason ?? '-'}/${sel.rows.length}r/${sel.attackerName || '?'}→${sel.targetName || '?'}`;
    const line = `${sig('my', extras.mySelection)} | ${sig('enemy', extras.enemySelection)}`;
    if (line !== lastSelectionSig) {
      lastSelectionSig = line;
      diagLog('skill-panel', `选中对预估 ${line}`);
    }
  }
  perSnap.set(cacheKey, extras);
  stripCache.set(snap, perSnap);
  return extras;
}
