/**
 * 悬浮助手 · 结算阵容快照装配（ADR-124 P1，2026-10-15）。
 *
 * ## 为什么需要
 * 图鉴「实战数据」分区（`PetDetailPage.tsx:1773-1784` / Android `BattleHistoryRepository`
 * 快照列）按 `{pets:[…]}` 形状逐只消费 `name / nature_name / trait_name / bloodline_type /
 * bloodline_element / skills[].name`。桌面助手结算落库（`assistantAutoPoller.settleBattle`）
 * 此前**不写任何快照** ⇒ 白名单收了 `assistant_sim` 但按精灵名逐只匹配恒 0 条，
 * 图鉴该分区对助手用户恒为空（ADR-124 §一.1 诊断）。
 *
 * ## 时序纪律（关键）
 * 快照必须在 `applyGameBoundaryCommon()` **之前**抓——结算路径该调用会
 * `resetProtocolTruthForNewGame()` + 清视觉名单 + `clearImportedTeam()`，之后协议真值
 * 与带入队全不可读。调用点 = `settleBattle()` 入口（该函数体内第一个 await 之前）。
 *
 * ## 数据可得性（L1-019：不猜不兜底，未知字段整键省略）
 * - **我方**：带入队（`getImportedMyPets`，含性格/个体/血脉/技能/球全配置）优先；
 *   未带入 → `getProtocolLineupForms('my')`（**协议真值**——CORR-RECOG-054 面板只读，
 *   用户修正不入真值层，快照不吃 `starterFormOverrides`；与实现同源，勿再写
 *   `getResolvedSlotForms` 旧口径）+ 图鉴形态特性名 + `battle_creatures` 已观测动态技
 *   （愿力变体等）；
 * - **敌方**：`getProtocolLineupForms('enemy')` + 图鉴形态特性名 + 已观测动态技；
 *   性格/血脉无来源 ⇒ 不写（读侧对缺失显示为空，不伪造默认值）。
 *
 * ✅ 符合 L1-003（装配在数据层，UI 只渲染）、L1-019（缺失字段不落假值）、L2-004（纯装配可单测）
 */
import { loadPetCatalog, normalizeNameForLookup, type PetFormEntry } from '@web/data/petCatalog';
import { loadSkillCatalog } from '@web/data/skillCatalog';
// 快照构造契约（纯函数，含单测；Web 与桌面共用 —— L2-011 禁复制）。
import { buildSideSnapshotJson, minimalPetFromForm, petNamesOf } from '@web/core/battleSnapshot';
import { getImportedMyPets } from './assistantTeamImport';
import {
  fetchMyRandomSlotUnitTypes,
  getProtocolBattleCreatures,
  getProtocolLineupForms,
  getProtocolLineupNames,
  getProtocolLineupRandomFlags,
  getProtocolSkillBarByCluster,
  getProtocolResonanceName,
} from './protocolTruthFeed';
import { natureIdToName } from '@web/core/lineupCodeCore';
import { diagLog } from './assistantCapture';
import { getImportedResonanceMagic } from './assistantTeamImport';
// ADR-364：逐槽取 creature（揭示序数组 ≠ 槽序，防血脉/性格/技能面串槽）。
import { creatureSlotLookup } from './protocolBloodline';

/** ADR-302 D1：随机位统计上报条目（协议源；`unit_type` 缺席 = null 不猜，L1-020 红线）。 */
export interface SettleRandomSlot {
  slot_index: number;
  unit_type: number | null;
  name?: string;
  form_name?: string;
}

/** 结算快照装配结果（JSON 串与对局上传同源；名单用于 stats 上传与留痕）。 */
export interface SettleSnapshots {
  myJson: string | undefined;
  opponentJson: string | undefined;
  myPetNames: string[];
  opponentPetNames: string[];
  /** ADR-302 D1：我方随机位（随 spec 顶层 `random_slots` 上报；空 = 全固定）。 */
  myRandomSlots: SettleRandomSlot[];
  /**
   * ADR-302 D11：我方逐槽形态身份（`StatPetRef`；形态命中带 `form_uid`——服务端精确
   * 解析，多形态物种不再落 `?`；本地图鉴未命中只带协议真值名，服务端物种级兜底）。
   */
  myPetRefs: import('@web/core/teamStatRefs').StatPetRef[];
}

/** 形态索引：物种名 / 形态名 / (物种+形态) 三元查找（同族多形态不丢形态）。 */
interface FormIndex {
  byPair: Map<string, PetFormEntry>;
  bySpecies: Map<string, PetFormEntry[]>;
  byFormName: Map<string, PetFormEntry | null>;
  all: PetFormEntry[];
}

function buildFormIndex(catalog: Awaited<ReturnType<typeof loadPetCatalog>>): FormIndex {
  const byPair = new Map<string, PetFormEntry>();
  const bySpecies = new Map<string, PetFormEntry[]>();
  const byFormName = new Map<string, PetFormEntry | null>();
  const all: PetFormEntry[] = [];
  for (const family of catalog) {
    for (const form of family.forms) {
      all.push(form);
      const p = normalizeNameForLookup(form.petName);
      const f = normalizeNameForLookup(form.formName);
      if (p) {
        const pair = `${p}|${f}`;
        if (!byPair.has(pair)) byPair.set(pair, form);
        const arr = bySpecies.get(p) ?? [];
        arr.push(form);
        bySpecies.set(p, arr);
      }
      if (f) {
        if (byFormName.has(f) && byFormName.get(f) !== form) byFormName.set(f, null);
        else byFormName.set(f, form);
      }
    }
  }
  return { byPair, bySpecies, byFormName, all };
}

/** 同族首选形态（主形态优先；默认形态其次；再无取第一条）。 */
function defaultFormOf(forms: PetFormEntry[]): PetFormEntry | undefined {
  return (
    forms.find((f) => f.isPrimaryForm) ??
    forms.find((f) => (f.formType ?? '') === 'default') ??
    forms[0]
  );
}

/**
 * 槽位名 + 形态名 → 图鉴形态。
 *
 * 2026-10-19 根因修复：`getResolvedSlotForms` 返回的是 **form_name**（如「极夜的样子」），
 * 旧实现拿它去查以 `petName`（如「乌拉塔」）为键的 Map ⇒ 恒查不到，助手局快照整侧为空，
 * 历史战报卡因此显示空头像。现按「物种+形态」精确匹配，并兼容只给物种名 / 只给形态名。
 */
function resolveSlotForm(index: FormIndex, petName: string, formName: string): PetFormEntry | undefined {
  const p = normalizeNameForLookup(petName);
  const f = normalizeNameForLookup(formName);
  if (p && f) {
    const exact = index.byPair.get(`${p}|${f}`);
    if (exact) return exact;
  }
  const speciesForms = p ? index.bySpecies.get(p) : undefined;
  if (speciesForms && speciesForms.length > 0) {
    if (f) {
      const byForm = speciesForms.find((form) => normalizeNameForLookup(form.formName) === f);
      if (byForm) return byForm;
    }
    return defaultFormOf(speciesForms);
  }
  if (f) {
    const unique = index.byFormName.get(f);
    if (unique) return unique;
    // 协议形态名可能是「物种名+形态名」整串（不同数据包写法）；做一次包含匹配。
    const contained = index.all.find((form) => {
      const full = normalizeNameForLookup(`${form.petName}${form.formName}`);
      return full && (full === f || f.includes(full) || full.includes(f));
    });
    if (contained) return contained;
  }
  return undefined;
}

/**
 * 结算时点抓双方阵容快照（见文件头「时序纪律」——必须在边界清空前调用）。
 *
 * 失败不抛出（结算收尾不得被快照装配打断）：任一异常 → 该侧 undefined + 留痕。
 */
export async function captureSettleSnapshots(): Promise<SettleSnapshots> {
  const empty: SettleSnapshots = {
    myJson: undefined,
    opponentJson: undefined,
    myPetNames: [],
    opponentPetNames: [],
    myRandomSlots: [],
    myPetRefs: [],
  };
  try {
    // ADR-302 D1：0x1316 随机位属性（结算帧没有；同一时序窗口内取，边界清空前有效）。
    const unitBySlot = await fetchMyRandomSlotUnitTypes();
    const [catalog, skillList] = await Promise.all([loadPetCatalog(), loadSkillCatalog()]);
    const formIndex = buildFormIndex(catalog);
    const skillNameById = new Map(skillList.map((s) => [s.id, s.name] as const));
    const creatures = getProtocolBattleCreatures();
    /**
     * ADR-405 D4：性格 id → 中文名（协议 f7 原文；快照契约字段 `nature_name`）。
     *
     * 2026-12-14：`effectiveNature`（= nature + f56/f57 性格修改覆盖，三字段齐才有值）优先
     * ——受覆盖的宠游戏内显示的是**生效性格名**（CORR-LINEUP-027 口径）；敌侧单视角无
     * f56/f57，`effectiveNature=null` ⇒ 回退 f7 原文名（ADR-305 仍标未取证）。
     *
     * 只翻译**本局实际出现的 id**（≤2×6 只）；wasm 未就绪/表外 → 跳过该只（不猜）。
     * 快照保留来源标记由记录侧 `sources` 表达，这里只做名称投影，不升级为「确认配置」。
     */
    const natureNameById = new Map<number, string>();
    {
      const ids = new Set<number>();
      for (const side of ['my', 'enemy'] as const) {
        for (const c of creatures?.[side] ?? []) {
          if (typeof c.nature === 'number' && c.nature > 0) ids.add(c.nature);
          if (typeof c.effectiveNature === 'number' && c.effectiveNature > 0) ids.add(c.effectiveNature);
        }
      }
      await Promise.all(
        [...ids].map(async (id) => {
          try {
            const name = await natureIdToName(id);
            if (name) natureNameById.set(id, name);
          } catch {
            /* wasm 未就绪：该 id 不翻译（缺键省略，不补假名） */
          }
        }),
      );
    }
    /** ADR-405 D4：协议技能栏（簇 → 4/7 技；结算前缓存仍在）。 */
    const skillBarByCluster = getProtocolSkillBarByCluster();

    /**
     * 协议名单 + 形态名 → 快照宠物项（物种名与形态名逐槽对齐；未命中不猜）。
     *
     * `statsNames`（ADR-241）：**统计上传专用**名字序列，与 `pets` 逐槽对齐——
     * 形态未命中的槽写 `?`（服务端按未识别槽处理：不入精灵级统计、只进阵容 key 的哨兵位），
     * 昵称不再冒充物种名上屏/入库。对局记录用的 `myJson` 仍保留原始帧名（个人回看不受影响）。
     *
     * ADR-302 D1：随机位槽**不进 `statsNames`**（每局抽到的精灵不同，进完整键必漂移），
     * 改落 `randomSlots`（slot_index + 0x1316 unit_type + 协议名，随 spec 顶层上报）；
     * `pets`（对局记录展示）不变，仍带 `is_random` 角标（ADR-293）。
     */
    const protocolPets = (
      side: 'my' | 'enemy',
    ): {
      pets: Array<Record<string, unknown>>;
      missed: string[];
      statsNames: string[];
      randomSlots: SettleRandomSlot[];
      statRefs: import('@web/core/teamStatRefs').StatPetRef[];
    } => {
      const names = getProtocolLineupNames(side);
      const forms = getProtocolLineupForms(side);
      // ADR-293：随机位标记与名单同序（展示用；不进 `pets` 的统计口径字段）。
      const randomFlags = getProtocolLineupRandomFlags(side);
      // ADR-364：reveal 序稀疏数组按 clusterId 定槽（不得按数组下标填槽）。
      const creatureAt = creatureSlotLookup(creatures?.[side]).at;
      /**
       * ADR-405 D4：逐槽协议可得配置（性格名/血脉）。
       * 只写**已观测**值，缺键省略（L1-019）；敌方血脉仅入快照留痕，不上屏（ADR-313 D5）。
       */
      const protocolExtras = (i: number): Record<string, unknown> => {
        const c = creatureAt(i);
        if (!c) return {};
        const out: Record<string, unknown> = {};
        // 2026-12-14：有效性格（含 f56/f57 覆盖）优先；无覆盖字段（敌侧/旧壳）回退 f7 原文。
        const natureId =
          typeof c.effectiveNature === 'number' && c.effectiveNature > 0
            ? c.effectiveNature
            : typeof c.nature === 'number' && c.nature > 0
              ? c.nature
              : undefined;
        const natureName = natureId != null ? natureNameById.get(natureId) : undefined;
        if (natureName) out.nature_name = natureName;
        const el = typeof c.bloodElement === 'string' && c.bloodElement ? c.bloodElement : null;
        if (el) {
          out.bloodline_type = el === 'leader' ? 'leader' : 'type';
          if (el !== 'leader') out.bloodline_element = el;
        }
        return out;
      };
      /**
       * ADR-405 D4：逐槽技能名——**协议技能栏（et=35/20）优先**，其次已观测动态技。
       * 技能栏 = 该宠当前 4 技（进化后 7 技）；`>=2` 才采用（残面不覆盖，沿用 ADR-258 口径）。
       */
      const protocolSkillNames = (i: number): string[] => {
        const c = creatureAt(i);
        const cluster = typeof c?.clusterId === 'number' ? c.clusterId : null;
        const bar = cluster != null ? skillBarByCluster.get(cluster) ?? [] : [];
        const fromBar = bar.map((id) => skillNameById.get(id) ?? '').filter((n) => Boolean(n));
        if (fromBar.length >= 2) return fromBar;
        return (c?.dynamicSkills ?? [])
          .map((s) => skillNameById.get(s.skillId) ?? '')
          .filter((n) => Boolean(n));
      };
      const missed: string[] = [];
      const statsNames: string[] = [];
      // ADR-302：仅 side='my' 收集（敌方 spec 只传名字，随机位/形态身份不消费）。
      const wantRandom = side === 'my';
      const randomSlots: SettleRandomSlot[] = [];
      const statRefs: import('@web/core/teamStatRefs').StatPetRef[] = [];
      const pets = names
        .map((name, i): Record<string, unknown> | null => {
          if (!name) {
            // 无名单名的随机位槽：0x1316 已知属性时仍收进 randomSlots（骨架聚合只用属性）。
            if (wantRandom && randomFlags[i] && unitBySlot.has(i)) {
              randomSlots.push({ slot_index: i, unit_type: unitBySlot.get(i) ?? null });
            }
            return null;
          }
          const form = resolveSlotForm(formIndex, name, forms[i] ?? '');
          const isRandom = Boolean(randomFlags[i]);
          const statsName = form?.petName ?? '?';
          if (wantRandom && isRandom) {
            const formName = form?.formName ?? forms[i] ?? '';
            randomSlots.push({
              slot_index: i,
              unit_type: unitBySlot.get(i) ?? null,
              ...(statsName !== '?' ? { name: statsName } : {}),
              ...(formName ? { form_name: formName } : {}),
            });
            // 随机位不进统计键/refs（ADR-302 D1，随机位走顶层 random_slots）。
            if (!form) {
              missed.push(`${name}${forms[i] ? `（${forms[i]}）` : ''}`);
              return { name, slot_index: i, is_random: true };
            }
            const observedRandom = protocolSkillNames(i);
            return {
              ...minimalPetFromForm(form, observedRandom),
              ...protocolExtras(i),
              slot_index: i,
              is_random: true,
            };
          }
          if (!form) {
            // 图鉴形态未命中也不丢槽：协议名单本身是真值，写「仅名字」条目（头像回落主形态/
            // 首字占位），避免整侧快照为空导致历史战报卡空头像（L1-019：不补未观测字段）。
            missed.push(`${name}${forms[i] ? `（${forms[i]}）` : ''}`);
            // ADR-302 D11：未命中推**协议真值名**（confToName 来源），服务端物种级兜底
            // （多形态物种保留展示名）——不再硬写 '?'（那会让服务端永久失去该槽信息）。
            statsNames.push(name);
            if (wantRandom) statRefs.push({ name });
            return { name, ...protocolExtras(i), slot_index: i };
          }
          const observed = protocolSkillNames(i);
          statsNames.push(form.petName);
          // ADR-302 D11：形态命中 → form_uid 直报（服务端精确解析，多形态物种不落 `?`）。
          if (wantRandom) {
            statRefs.push({
              name: form.petName,
              ...(form.formUid ? { form_uid: form.formUid } : {}),
              ...(form.formId != null ? { form_id: form.formId } : {}),
            });
          }
          return {
            ...minimalPetFromForm(form, observed),
            ...protocolExtras(i),
            slot_index: i,
          };
        })
        .filter((p): p is Record<string, unknown> => Boolean(p));
      return { pets, missed, statsNames, randomSlots, statRefs };
    };

    // ── 我方：带入队全配置优先（wasm 宠物 JSON 直通，与 LocalAiBattlePage 快照同形） ──
    //
    // ADR-293：`getImportedMyPets()` **保留 null 占位**（随机槽/空槽），槽序与队内 6 槽对齐。
    // 随机槽的游戏内真值只能来自协议名单（0x132c 抽到的 `confId`），故：
    // - 固定槽照旧写进 `pets`（统计口径不变）；
    // - 随机槽写进顶层 `random_slots`（仅展示：真实形态 + 「?」角标）。
    const importedSlots = getImportedMyPets();
    const importedPets = (importedSlots ?? []).filter(
      (p): p is Record<string, unknown> => Boolean(p),
    );
    let myPets: Array<Record<string, unknown>>;
    /** ADR-293：随机位展示名单（`{slot_index,name,form_name,is_random}`；仅展示，不入统计）。 */
    const myRandomSlotsDisplay: Array<Record<string, unknown>> = [];
    /** ADR-302 D1：随机位统计上报名单（协议源；无名字但 0x1316 属性已知也收——骨架聚合只用属性）。 */
    let myRandomSlotsStats: SettleRandomSlot[] = [];
    /** ADR-302 D11：统计形态身份（协议路径来自 protocolPets.statRefs；带入队路径下方构建）。 */
    let myStatRefs: import('@web/core/teamStatRefs').StatPetRef[] = [];
    /** 统计上传名字序列（ADR-241 / D11：形态命中用物种名，未命中用协议真值名——服务端物种级兜底）。 */
    let myStatsNames: string[];
    if (importedPets.length > 0 && importedSlots) {
      // 带入队配置（wasm 宠物 JSON）只带物种名，不带形态名；协议本侧形态已知且**同槽同名**
      // 时补 form_name（名字不一致不硬塞，防首发旋转/换序串形态——L1-019）。
      const lineupNames = getProtocolLineupNames('my');
      const lineupForms = getProtocolLineupForms('my');
      const randomFlags = getProtocolLineupRandomFlags('my');
      myPets = [];
      importedSlots.slice(0, 6).forEach((pet, i) => {
        if (pet) {
          const name = typeof pet.name === 'string' ? pet.name : '';
          const formName = lineupForms[i] ?? '';
          const sameSlot =
            Boolean(name) &&
            Boolean(formName) &&
            normalizeNameForLookup(name) === normalizeNameForLookup(lineupNames[i] ?? '');
          myPets.push({
            ...(sameSlot ? { ...pet, form_name: formName } : pet),
            slot_index: i,
            ...(randomFlags[i] ? { is_random: true } : {}),
          });
          return;
        }
        // 空槽：只有「协议判定为随机位」时才补（非随机空槽保持空缺，不猜）。
        if (!randomFlags[i]) return;
        const name = (lineupNames[i] ?? '').trim();
        const unit = unitBySlot.get(i) ?? null;
        const form = name ? resolveSlotForm(formIndex, name, lineupForms[i] ?? '') : undefined;
        const displayName = name ? form?.petName ?? name : '';
        const formName = form?.formName ?? (name ? lineupForms[i] ?? '' : '');
        // ADR-302 统计：名字与 0x1316 属性都未知 ⇒ 不猜；有属性（即使名单名缺席）也上报。
        if (!name && unit === null) return;
        myRandomSlotsStats.push({
          slot_index: i,
          unit_type: unit,
          ...(displayName ? { name: displayName } : {}),
          ...(formName ? { form_name: formName } : {}),
        });
        // ADR-293 展示：维持原判据（有名单名才补展示条目），记录快照行为不变。
        if (!name) return;
        myRandomSlotsDisplay.push({
          slot_index: i,
          name: displayName,
          ...(form?.formName
            ? { form_name: form.formName }
            : lineupForms[i]
              ? { form_name: lineupForms[i] }
              : {}),
          is_random: true,
        });
      });
      diagLog(
        'auto',
        `结算快照·我方取带入队配置（${importedPets.length} 只，全字段）` +
          `；随机位展示补位 ${myRandomSlotsDisplay.length} 只（不进统计口径）` +
          `；随机位统计上报 ${myRandomSlotsStats.length} 只（ADR-302）`,
      );
      myStatsNames = petNamesOf(myPets);
      // ADR-302 D11：带入队槽 → 形态身份。wasm 快照不带 formUid（toWasmPetForm 输出无此键），
      // 经「协议同槽形态名」解析（sameSlot 守卫沿用：名字不一致不硬塞，防首发旋转串形态）。
      myStatRefs = importedSlots.slice(0, 6).flatMap((pet, i) => {
        if (!pet) return []; // 空槽/随机位（随机位走 myRandomSlotsStats，D1）
        const petName = typeof pet.name === 'string' ? pet.name : '';
        if (!petName) return [];
        const formName = lineupForms[i] ?? '';
        const sameSlot =
          Boolean(formName) &&
          normalizeNameForLookup(petName) === normalizeNameForLookup(lineupNames[i] ?? '');
        const form = sameSlot ? resolveSlotForm(formIndex, petName, formName) : undefined;
        return [{
          name: form?.petName ?? petName,
          ...(form?.formUid ? { form_uid: form.formUid } : {}),
          ...(form?.formId != null ? { form_id: form.formId } : {}),
        }];
      });
    } else {
      const resolved = protocolPets('my');
      myPets = resolved.pets;
      myStatsNames = resolved.statsNames;
      myRandomSlotsStats = resolved.randomSlots;
      myStatRefs = resolved.statRefs;
      diagLog(
        'auto',
        `结算快照·我方未带入 → 形态档（${myPets.length}/6；性格/血脉无来源不写）${
          resolved.missed.length > 0 ? `；未命中：${resolved.missed.join('、')}` : ''
        }` + `；随机位统计上报 ${myRandomSlotsStats.length} 只（ADR-302）` + `；形态身份 ${myStatRefs.filter((r) => r.form_uid).length}/${myStatRefs.length} 携 form_uid（D11）`,
      );
    }

    // ── 敌方：协议/修正形态名 + 图鉴特性 + 已观测动态技（未观测不猜） ──
    const resolvedOpponent = protocolPets('enemy');
    const opponentPets = resolvedOpponent.pets;
    if (opponentPets.length === 0) {
      diagLog(
        'auto',
        `结算快照·敌方形态档为空（图鉴未命中/名单未达）——该侧快照省略（不猜）${
          resolvedOpponent.missed.length > 0 ? `；未命中：${resolvedOpponent.missed.join('、')}` : ''
        }`,
      );
    } else if (resolvedOpponent.missed.length > 0) {
      diagLog('auto', `结算快照·敌方形态档命中 ${opponentPets.length}/6；未命中：${resolvedOpponent.missed.join('、')}`);
    }

    return {
      myJson: buildSideSnapshotJson(
        myPets,
        myRandomSlotsDisplay,
        // ADR-405 D4：队伍共鸣魔法（协议 f35 优先，带入队配置兜底；未观测省略）。
        (() => {
          const magic = getProtocolResonanceName() ?? getImportedResonanceMagic();
          return magic ? { resonance_magic: magic } : undefined;
        })(),
      ),
      opponentJson: buildSideSnapshotJson(opponentPets),
      // ADR-241/D11：统计上传名字序列（形态命中物种名 / 未命中协议真值名——服务端归一）。
      // ADR-302 D1：随机位不进 `myPetNames`（完整键会漂移），随 `myRandomSlots` 顶层上报。
      myPetNames: myStatsNames,
      opponentPetNames: petNamesOf(opponentPets),
      myRandomSlots: myRandomSlotsStats,
      // ADR-302 D11：形态身份随 spec pets 上报（form_uid 直报 ⇒ 多形态物种不落 `?`）。
      myPetRefs: myStatRefs,
    };
  } catch (e) {
    diagLog('auto', `结算快照装配失败（该侧省略，不阻断结算）：${e instanceof Error ? e.message : String(e)}`);
    return empty;
  }
}
