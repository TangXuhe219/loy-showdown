/**
 * 悬浮助手 · 队伍带入（L-13 · 2026-09-21）。
 *
 * 设计基准（temp_references/docs/悬浮助手使用自动推进流程.md §1）：
 * 「我方阵容**优先按照用户已保存的阵容匹配**，用户可选一个阵容带入对局」——
 * 我方配置的第一来源 = 本地阵容库（teamStore 的 Team，含技能 id/个体/性格/血脉/咕噜球全套），
 * 视觉识别只作交叉校验。此前 Windows 把我方配置全押视觉识别 ⇒ 识别一垮引擎播种即跳过
 * （L-12：引擎整局 off，军师未就绪的直接根因）。
 *
 * 跨窗协作：选择入口在**浮窗首发面板**（overlay 窗），引擎播种在**主窗** poller——
 * 本模块在主窗挂 `assistant://lineup-team-import` 监听（overlay 发 teamId），
 * 收到后从 teamStore 取队 → 图鉴 + 技能库转 wasm 配置 → 供 `ensureEngineSession` 消费。
 *
 * ADR-132 F-95（2026-10-16 实机 08:1x 批用户口径）：**自动代入**——「已配置的阵容应自动
 * 匹配并带入，不需要每次手动选」。触发 = 协议名单事件（0x3bc/0x1316 形态级/0x132c）与
 * **首发确认回注**（金标准名单），无新增轮询（D2=(b)）；匹配策略 = 名单名集合**精确命中
 * 唯一队** ⇒ 自动代入，歧义 ⇒ 最近使用队 + 留痕，未命中 ⇒ 不代入（回落图鉴预填=现状）+
 * 近命中留痕（不擅自代入，L1-019）；**自动代入永不劣于现状**（已有带入即跳过）。
 *
 * 纪律：随机精灵位（slotType='random'）不预置配置（游戏开局随机抽取，谁上场由识别校准回填）；
 * 转换失败的槽位跳过并留痕（不猜不兜底，L1-019）。
 *
 * 合规：✅ 符合 L1-003（配置构建下沉数据层）、L1-012（跨窗走 Tauri 事件契约）、L1-019（不猜）、
 * L2-008（单文件专注）。
 */
import { loadTeams, type Team, type IvStat } from '@web/data/teamStore';
import { loadPetCatalog } from '@web/data/petCatalog';
import { seedDataSource } from '@web/data/seedDataSource';
import { loadSkillCatalog } from '@web/data/skillCatalog';
import { toWasmPetForm } from '@web/core/teamToWasm';
import { freezeTeamCard } from '@web/core/battleTeamCard';
import { diagLog } from './assistantCapture';
import {
  getFrozenGamescriptSnapshot,
  setFrozenGamescriptSnapshot,
} from './assistantTeamCardSnapshot';
import {
  normalizeTradToSimp,
  setImportedSkillsByPet,
  setImportedIvTextByPet,
  type ImportedSkillFace,
} from './assistantBattleMirror';
import { resolvePetNameForMatch, getProtocolBattleEpoch } from './protocolTruthFeed';

/** 事件名（overlay → 主窗；字面值即契约，两端同源引用本常量导出）。 */
export const EV_LINEUP_TEAM_IMPORT = 'loy:overlay:lineup-team-import';

/** 已带入的我方 wasm 配置（槽位序 = 队伍槽序，含 null 占位槽；随机位为 null）。 */
let importedPets: Array<Record<string, unknown> | null> | null = null;
let importedTeamName: string | null = null;
/**
 * 该队携带的共鸣魔法名（`愿力强化` / `进化之力` / `光合治愈`；null = 未设置/未解析）。
 *
 * 2026-11-04：Team 只存 `magicId`（item_id），引擎要名称/类型键 ⇒ 带入时经
 * `resonance_magics.json` 反查一次并存下（与 Android `ResonanceMagics.byItemId` 同语义）。
 * 不传 ⇒ 引擎 `has_resonance_magic()` 恒 false ⇒ 合法动作里永远没有愿力冲击。
 */
let importedResonanceMagic: string | null = null;
/**
 * 带入时的**对局纪元**（2026-10-21）。带入是「本局」语义：跨局残留的带入队会把上一局
 * 6 只配置整份塞进本局引擎（用户实机「我方精灵整局是上一局队伍」）。
 * 播种方（ensureEngineSessionInner）比对纪元，不一致即丢弃并按本局名单重建。
 */
let importedEpoch = 0;
/**
 * ADR-305 AD-4（P2，2026-11-07）：我方配置**统计回流**快照（`formUid` + 性格名 + 技能 id）。
 *
 * 与 `importedPets` 的区别：后者是喂引擎的 wasm 形态（名字空间、字段被转换），
 * 本快照保留**权威 id**（`formUid` 与游戏技能 id）——统计侧键要求恒 ID（ADR-305 AD-6）。
 * 结算上报时随 `battleId` 一起提交（`myTeamConfig`），只用于「我方配置分布」统计。
 */
export type MyTeamConfigSnapshot = {
  formUid: string;
  nature: string | null;
  skillIds: number[];
};
let importedMyTeamConfig: MyTeamConfigSnapshot[] | null = null;
/**
 * ADR-493 P5：开局带入时冻结的我方队伍 id + 队卡快照（`team_gamescript/v1` 原样 JSON 字符串）。
 * 供悬浮助手局落 BattleRecord.myTeamId / myGamescriptSnapshot（复盘计划对照与上传 team_context）；
 * 无带入 ⇒ null；在 `clearImportedTeam()` 前读取（结算落库早于边界清空）。
 */
let importedTeamId: string | null = null;

/** 读我方配置统计快照（null = 本局未带入/已清空）。须在 `clearImportedTeam()` 前读取。 */
export function getMyTeamConfigSnapshot(): MyTeamConfigSnapshot[] | null {
  return importedMyTeamConfig;
}

/** ADR-493 P5：读开局冻结的我方队伍 id（null = 本局未带入/已清空）。 */
export function getImportedTeamId(): string | null {
  return importedTeamId;
}

/** ADR-493 P5：读开局冻结的队卡快照 JSON（null = 无带入或队伍无剧本/已清空）。 */
export function getImportedGamescriptSnapshot(): string | null {
  return getFrozenGamescriptSnapshot();
}

/** 读态（ensureEngineSession 消费）：null = 本局未带入（走视觉+白名单兜底路径）。 */
export function getImportedMyPets(): Array<Record<string, unknown> | null> | null {
  return importedPets;
}

export function getImportedTeamName(): string | null {
  return importedTeamName;
}

/**
 * 共鸣魔法 item_id → 名称（`resonance_magics.json` 单一源；未命中/加载失败 ⇒ null 不猜）。
 *
 * 引擎 `resonance_type_key` 接受中文名（愿力强化/进化之力/光合治愈）与英文键，
 * 这里给中文名即可（与 Android `ResonanceMagics.byItemId().name` 同源同义）。
 */
async function resolveMagicName(itemId: number | null | undefined): Promise<string | null> {
  if (itemId == null) return null;
  try {
    const res = await seedDataSource.loadResonanceMagics();
    return (res.resonance_magics ?? []).find((m) => m.item_id === itemId)?.name ?? null;
  } catch {
    return null;
  }
}

/** 已带入队伍的共鸣魔法名（null = 未带入/未设置；播种时写 `my_resonance_magic`）。 */
export function getImportedResonanceMagic(): string | null {
  return importedResonanceMagic;
}

/** 带入时的对局纪元（0 = 带入发生在首次 0x3bc 之前/旧壳，播种侧按「无法校验」处理）。 */
export function getImportedTeamEpoch(): number {
  return importedEpoch;
}

/** 2026-10-19：把带入配置的逐宠 4 技发布给镜像（浮窗替补技能区显示配置，不落图鉴学习面）。 */
function publishImportedSkills(pets: Array<Record<string, unknown> | null> | null): void {
  const out: Record<string, ImportedSkillFace[]> = {};
  for (const p of pets ?? []) {
    if (!p) continue;
    const name = typeof p.name === 'string' ? p.name : '';
    // ★ ADR-367：兼容两种队伍存储形态——数组（旧）与 **id→条目映射**（teams.json 现形，
    // 键即技能 id）。旧实现只认数组 ⇒ 映射形态整份丢空（无带入面）。
    const skillsRaw = p.skills;
    const skills: Array<Record<string, unknown>> = Array.isArray(skillsRaw)
      ? (skillsRaw as Array<Record<string, unknown>>)
      : skillsRaw && typeof skillsRaw === 'object'
        ? Object.entries(skillsRaw as Record<string, unknown>)
            .map(([sid, v]) =>
              v && typeof v === 'object'
                ? ({ id: Number(sid), ...(v as Record<string, unknown>) } as Record<string, unknown>)
                : null,
            )
            .filter((x): x is Record<string, unknown> => x !== null)
        : [];
    if (!name || skills.length === 0) continue;
    const faces: ImportedSkillFace[] = [];
    for (const s of skills) {
      const nm = typeof s.name === 'string' ? s.name : '';
      if (!nm || nm === '撞击') continue;
      // ★ ADR-367：技能 id 随面发布（旧实现丢弃 ⇒ 带入面只能按旧图鉴名上屏，
      // 7070290「相位移动」对照现名「过山车」⇒ 按名匹配伤害预估 miss）。
      const sid =
        typeof s.id === 'number' && s.id > 0
          ? s.id
          : typeof s.skill_id === 'number' && s.skill_id > 0
            ? s.skill_id
            : undefined;
      faces.push({
        name: nm,
        type: typeof s.type === 'string' ? s.type : '',
        power: typeof s.power === 'number' ? s.power : 0,
        energyCost:
          typeof s.energy_cost === 'number'
            ? s.energy_cost
            : typeof s.energyCost === 'number'
              ? s.energyCost
              : 0,
        ...(sid != null ? { id: sid } : {}),
      });
    }
    if (faces.length > 0) out[name] = faces;
  }
  setImportedSkillsByPet(out);
}

/** 会话边界清空（stopAssistantAutoLoop 同位调用；下一局重新选择）。 */
export function clearImportedTeam(): void {
  if (importedPets !== null || importedTeamName !== null) {
    diagLog('team-import', '队伍带入已清空（会话边界）');
  }
  importedPets = null;
  importedTeamName = null;
  importedResonanceMagic = null;
  importedEpoch = 0;
  importedMyTeamConfig = null;
  importedTeamId = null;
  setFrozenGamescriptSnapshot(null);
  publishImportedSkills(null);
  setImportedIvTextByPet({});
}

/** Team → wasm 配置数组（槽序保位；随机位/空位/转换失败 = null 并留痕）。
 *  ADR-305 AD-4：同时产出**统计回流快照**（权威 formUid + 性格名 + 技能 id）。 */
async function convertTeam(
  team: Team,
): Promise<{
  pets: Array<Record<string, unknown> | null>;
  config: MyTeamConfigSnapshot[];
}> {
  const [catalog, skillList] = await Promise.all([loadPetCatalog(), loadSkillCatalog()]);
  const byId = new Map(catalog.map((f) => [f.id, f]));
  const skillMap = new Map(skillList.map((s) => [s.id, s] as const));
  const out: Array<Record<string, unknown> | null> = [];
  /** ADR-305 AD-4：统计回流快照（只收真实固定槽；随机位/空槽不进）。 */
  const config: MyTeamConfigSnapshot[] = [];
  /** 逐宠个体文案（内部刻度 0~60，与 Android ivSummary 同口径）。 */
  const ivTextByName: Record<string, string> = {};
  const ivLabels: Array<[IvStat, string]> = [
    ['hp', '生命'],
    ['attack', '物攻'],
    ['magicAttack', '魔攻'],
    ['defense', '物防'],
    ['magicDefense', '魔防'],
    ['speed', '速度'],
  ];
  let failed = 0;
  let slotNo = 0;
  for (const slot of team.slots) {
    slotNo += 1;
    const pet = slot.pet;
    if (!pet || slot.slotType === 'random') {
      out.push(null);
      continue;
    }
    const family = byId.get(pet.familyId);
    const form = family
      ? (family.forms.find((f) => f.formId === pet.formId) ?? family.mainForm)
      : null;
    if (!form) {
      failed += 1;
      out.push(null);
      continue;
    }
    if (pet.ivs) {
      // 只列非 0 维（0 = 用户未加点；整表缺失 = 满个体兜底，不编数值）。
      const parts = ivLabels
        .map(([k, label]) => {
          const v = pet.ivs?.[k];
          return typeof v === 'number' && v > 0 ? `${label}${Math.round(v)}` : null;
        })
        .filter((x): x is string => Boolean(x));
      if (parts.length > 0) ivTextByName[form.petName] = parts.join(' ');
    }
    // ADR-305 AD-4：统计回流快照（权威 id 空间；随机位槽 slotType==='random' 已在上方跳过）。
    const cfgSkills = Array.isArray(pet.skills)
      ? pet.skills.filter((x): x is number => typeof x === 'number' && x > 0)
      : [];
    if (form.formUid) {
      config.push({
        formUid: form.formUid,
        nature: typeof pet.nature === 'string' && pet.nature.trim() ? pet.nature.trim() : null,
        skillIds: cfgSkills,
      });
    }
    out.push(
      toWasmPetForm(
        form,
        pet.nature,
        skillMap,
        pet.ivs,
        pet.bloodline,
        pet.skills,
        pet.ballType,
        // 2026-10-19（化茧/萌化缺失根因）：退化链源必须随配置带入，否则引擎
        // devolution_chain=null ⇒ moe_cap=0 ⇒ 化茧/赤子之心萌化永远不触发。
        family?.forms ?? [],
      ) as unknown as Record<string, unknown>,
    );
    // 2026-10-18 用户核对口径：把「实际代入的槽位配置」逐槽留痕——技能/个体/性格
    // 是否按队伍配置进入引擎，一眼可查；个体内部刻度 = 游戏值×6（7→42/8→48/9→54/10→60），
    // 未配置 ivs 的旧槽按满个体（slotIvsToStats 的既有兜底）。
    diagLog(
      'team-import',
      `带入槽${slotNo} ${form.petName}：性格=${pet.nature ?? '未设置'} 个体=${pet.ivs ? JSON.stringify(pet.ivs) : '未设置(按满60)'} 技能=${pet.skills?.length ?? 0} 血脉=${pet.bloodline ?? '无'} 咕噜球=${pet.ballType ?? '无'}`,
    );
  }
  if (failed > 0) {
    diagLog('team-import', `队伍「${team.name}」转换失败槽位 n=${failed}（图鉴未命中）`);
  }
  setImportedIvTextByPet(ivTextByName);
  return { pets: out, config };
}

/** 处理带入请求（主窗监听回调）：解析 teamId → 转换 → 落态。 */
async function applyTeamImport(teamId: string): Promise<void> {
  try {
    const teams = loadTeams();
    const team = teams.find((t) => t.id === teamId);
    if (!team) {
      diagLog('team-import', `带入失败：队伍 ${teamId} 不在本地库（共 ${teams.length} 支）`);
      return;
    }
    const { pets, config } = await convertTeam(team);
    const named = pets.filter((p): p is Record<string, unknown> => p !== null);
    if (named.length === 0) {
      diagLog('team-import', `队伍「${team.name}」无可用水晶槽（全空/随机位）——不带入`);
      return;
    }
    importedPets = pets;
    importedMyTeamConfig = config;
    importedTeamName = team.name;
    const frozen = freezeTeamCard(team);
    importedTeamId = frozen.teamId;
    setFrozenGamescriptSnapshot(frozen.gamescriptSnapshot);
    importedResonanceMagic = await resolveMagicName(team.magicId);
    importedEpoch = getProtocolBattleEpoch();
    publishImportedSkills(pets);
    diagLog(
      'team-import',
      `队伍带入成功：「${team.name}」配置槽 ${named.length}/${pets.length}（纪元=${importedEpoch || '-'}；队卡=${frozen.gamescriptSnapshot ? '已冻结' : '无'}；引擎我方侧将以此为准，识别仅交叉校验）`,
    );
  } catch (e) {
    diagLog('team-import', `带入异常：${String(e)}`);
  }
}

/** 挂载监听（主窗 assistantBackgroundBoot 同位调用；幂等）。 */
let mounted = false;
export function mountTeamImportListener(): void {
  if (mounted) return;
  void (async () => {
    const { listen } = await import('@tauri-apps/api/event');
    await listen<{ teamId?: string }>(EV_LINEUP_TEAM_IMPORT, (event) => {
      const teamId = event.payload?.teamId;
      if (typeof teamId === 'string' && teamId) void applyTeamImport(teamId);
    });
    mounted = true;
    diagLog('team-import', '带入监听已挂载（主窗）');
  })();
}

// ── ADR-132 F-95：阵容自动代入（D2=(b) 协议事件 / 确认回注触发）────────────────────

/** 最近一次自动代入队 id（歧义消解用；跨局持久——「最近使用队」语义）。 */
const LAST_TEAM_KEY = 'assistant.lastAutoImportedTeamId';
/** 自动代入尝试的签名去重（名单集合 + 来源；不变则静默——协议名单每次变化才重试）。 */
let lastTrySig = '';
/** 自动代入成功回执（供 poller 回注引擎）。 */
export interface AutoImportResult {
  teamId: string;
  teamName: string;
  /** 槽位序 = 队伍槽序（含 null 占位；随机位/空位为 null）。 */
  pets: Array<Record<string, unknown> | null>;
}

/** 名单名归一（零宽/空白剥离 + 繁简折叠 + 昵称别名归一——名字入口统一口径）。 */
function normName(n: string): string {
  return normalizeTradToSimp(resolvePetNameForMatch(n)).replace(/[\u200b-\u200d\ufeff\s]/g, '').trim();
}

/**
 * ADR-132 F-95：**阵容自动代入**（2026-10-16 用户口径「已配置阵容应自动匹配带入」）。
 *
 * 触发（事件驱动，无新增轮询）：协议名单事件（0x3bc / 0x1316 形态级 / 0x132c）与首发
 * **确认回注**（金标准名单）——调用方给名；签名去重（名单集合不变则静默）。
 * 匹配（D2 细化）：名单名集合（归一后）**精确命中唯一队** ⇒ 代入；歧义（多队同集合）⇒
 * 最近一次自动代入队优先、其次 updatedAt 最新，并留痕「可手动更换」；**未命中 ⇒ 不代入**
 *（回落图鉴预填=现状）；存在 ≥4 名重合的近命中队时留痕提示（供手动选择，不擅自代入）。
 * @returns 成功回执（含 pets，供调用方回注引擎）；未代入 = null。
 */
export async function tryAutoImportTeam(
  myNames: Array<string | null>,
  source: string,
): Promise<AutoImportResult | null> {
  try {
    const rosterSet = new Set(myNames.map((n) => (n ? normName(n) : '')).filter(Boolean));
    const sig = `${source}|${[...rosterSet].sort().join(',')}`;
    if (sig === lastTrySig) return null;
    lastTrySig = sig;
    if (importedPets !== null) {
      diagLog('team-import', `自动代入跳过（已有带入「${importedTeamName ?? '-'}」· ${source}）——自动代入永不劣于现状`);
      return null;
    }
    if (rosterSet.size < 6) {
      diagLog('team-import', `自动代入等待：名单仅 ${rosterSet.size}/6（${source}）——名单齐备/确认回注后再试`);
      return null;
    }
    let teams: Team[] = [];
    try {
      teams = loadTeams();
    } catch {
      teams = [];
    }
    if (teams.length === 0) return null; // 无本地队伍库：静默（回落现状）
    const scored = teams.map((t) => {
      const names = new Set(
        t.slots
          .map((s) => s.pet?.name ?? '')
          .filter(Boolean)
          .map(normName),
      );
      const overlap = [...rosterSet].filter((n) => names.has(n)).length;
      const exact = names.size === rosterSet.size && overlap === rosterSet.size;
      return { team: t, overlap, exact };
    });
    const exactTeams = scored.filter((s) => s.exact);
    if (exactTeams.length === 0) {
      const near = scored.filter((s) => s.overlap >= 4).sort((a, b) => b.overlap - a.overlap)[0];
      if (near) {
        diagLog(
          'team-import',
          `自动代入未命中（${source}）：名单[${[...rosterSet].join('、')}] 与「${near.team.name}」重合 ${near.overlap}/${rosterSet.size}（非精确 ⇒ 不擅自代入，可手动选择）`,
        );
      } else {
        diagLog('team-import', `自动代入未命中（${source}）：本地 ${teams.length} 支队伍均与名单无足量重合`);
      }
      return null;
    }
    let pick = exactTeams[0].team;
    if (exactTeams.length > 1) {
      const lastId = (() => {
        try {
          return window.localStorage?.getItem(LAST_TEAM_KEY) ?? null;
        } catch {
          return null;
        }
      })();
      const last = exactTeams.find((s) => s.team.id === lastId);
      pick = last
        ? last.team
        : [...exactTeams].sort((a, b) => (b.team.updatedAt ?? 0) - (a.team.updatedAt ?? 0))[0].team;
      diagLog(
        'team-import',
        `自动代入歧义（${exactTeams.length} 支同名名单队）：取${last ? '最近使用' : '最近更新'}队「${pick.name}」（可手动更换）`,
      );
    }
    const { pets, config } = await convertTeam(pick);
    const named = pets.filter((p) => p !== null).length;
    if (named === 0) {
      diagLog('team-import', `自动代入放弃：「${pick.name}」无可用配置槽（全空/随机位）`);
      return null;
    }
    importedPets = pets;
    importedMyTeamConfig = config;
    importedTeamName = pick.name;
    const frozen = freezeTeamCard(pick);
    importedTeamId = frozen.teamId;
    setFrozenGamescriptSnapshot(frozen.gamescriptSnapshot);
    importedResonanceMagic = await resolveMagicName(pick.magicId);
    importedEpoch = getProtocolBattleEpoch();
    publishImportedSkills(pets);
    try {
      window.localStorage?.setItem(LAST_TEAM_KEY, pick.id);
    } catch {
      /* 存储不可用不影响代入 */
    }
    diagLog(
      'team-import',
      `队伍**自动代入**（${source}）：「${pick.name}」配置槽 ${named}/${pets.length}（名单精确匹配；队卡=${frozen.gamescriptSnapshot ? '已冻结' : '无'}；引擎我方侧以此为准，识别仅交叉校验）`,
    );
    return { teamId: pick.id, teamName: pick.name, pets };
  } catch (e) {
    diagLog('team-import', `自动代入异常（不阻断）：${String(e)}`);
    return null;
  }
}

/** 会话边界重置自动代入去重签名（下一局名单变化即重新尝试）。 */
export function resetAutoImportDedupe(): void {
  lastTrySig = '';
}
