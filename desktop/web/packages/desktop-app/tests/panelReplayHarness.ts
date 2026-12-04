/**
 * ADR-345 · 面板真值回放 harness（被 tests/panelTruthReplay.test.ts 消费）。
 *
 * 单局回放 + 六类不变量断言。路径纪律：本模块**只**读调用方传入的 tick 文件与
 * 仓库内固定数据文件（WEBAPP_DATA 白名单），不接触任何环境变量路径。
 * 真值模块（protocolTruthFeed/assistantProtocolSeam/skillNameGuards）经 file URL
 * 动态加载；invoke 桩答案由本模块按 tick 注入 globalThis.__PANEL_REPLAY_INVOKE。
 *
 * ## 侧闭集（地面真值）的来源与口径
 *
 * 每局的「我方/敌方名字闭集」来自三类**协议事实**（任一可得即参与，全部独立于被测 TS 态）：
 * 1. `0x1316` enter_lineup：双侧每只的协议名 + baseConfId；
 * 2. `0x3bc` 首发名单（tick 载荷 `starter_lineup.myWhitelistJson`）：我方 6 只；
 * 3. `0x132c` roster 行（按 playerId 分两组，confId → 图鉴 pet_name/form_name）。
 *
 * 我方组判定（确定性联立，命中不足即 null 不猜）：roster 两组里，与「0x1316 我方 conf」
 * 或「首发名单名字」重合 ≥2 的那组。闭集里同一只精灵收全部已知名字变体（协议名/图鉴名/
 * 形态名）——断言只抓**确凿错误**：
 *
 * | # | 不变量 | 判定 |
 * |---|---|---|
 * | 1 | 占位名零泄漏 | 号位名/回合动态行技能名命中 isPlaceholderSkillName |
 * | 2 | 侧别闭集 | 名单里的名字 ∈ 对侧闭集 且 ∉ 本侧闭集（串侧） |
 * | 3 | 号位序 | 号位名序列 ≠ 协议 equippedIds 序 |
 * | 4 | 阵亡错侧 | 阵亡名 ∈ 对侧闭集 且 ∉ 本侧闭集 |
 * | 5 | 归属错侧 | 回合动态行精灵 ∈ 对侧闭集 且 ∉ 本侧闭集 |
 * | 6 | 跨局残留 | 上一局**敌方**闭集里的名字出现在本局面板，且不属本局任一闭集 |
 *
 * 2/4/5/6 只在本局闭集可判（closureKnown）时评估；不可判的局显式计数，不当通过。
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PKG_DIR = path.dirname(__dirname);
// 仓库根 = desktop-app → packages → web → desktop → repo（dirname 逐级上溯）。
const REPO = path.dirname(path.dirname(path.dirname(path.dirname(PKG_DIR))));
const WEBAPP_DATA = path.resolve(REPO, 'desktop', 'web', 'packages', 'web-app', 'public', 'data');
const SRC_LIB = path.resolve(PKG_DIR, 'src', 'lib');
const DATA_FILE_ALLOW = /^[\w.-]+\.json$/;

async function loadLib(name: string): Promise<any> {
  return import(pathToFileURL(path.join(SRC_LIB, name)).href);
}

/** 固定数据文件白名单读取（名字不含路径分隔符；目标必须落在 WEBAPP_DATA 内）。 */
function readDataFile(name: string): string | null {
  if (!DATA_FILE_ALLOW.test(name)) return null;
  const base = path.resolve(WEBAPP_DATA);
  const target = path.resolve(base, name);
  if (target === base || !target.startsWith(base + path.sep)) return null;
  return fs.existsSync(target) ? fs.readFileSync(target, 'utf8') : null;
}

export type Answers = Record<string, { ok?: string; err?: string }>;
export type Tick = { type: 'tick'; tWallUs: number; payloads: any[]; answers: Answers };
export type EnterPet = { petId: number | null; pos: number | null; confId: number | null; baseConfId: number | null; name: string; entered: boolean | null };
export type RosterRow = { cluster: number; confId: number; formConfId?: number; playerId: number; hp?: number; state?: number };
export type Facts = {
  enterLineup: { applicable?: boolean; my?: EnterPet[]; enemy?: EnterPet[] } | null;
  rosters: RosterRow[];
  turns: { turn?: number; skill_pools?: string | null; magic_usage?: string | null }[];
  castEvents: any[];
  deaths: any[];
};
export type Check = { violations: string[]; measured: number };
export type GameReport = Record<string, unknown> & { ledgerId: string; closureKnown: boolean };
export type Modules = {
  feed: any;
  seam: any;
  isPlaceholder: (n: string | null | undefined) => boolean;
  idToName: Map<string, string>;
  confNames: Map<number, string[]>;
};

const mkCheck = (): Check => ({ violations: [], measured: 0 });
function note(check: Check, msg: string) {
  if (check.violations.length < 8) check.violations.push(msg);
}

export async function loadModules(): Promise<Modules> {
  const feed = await loadLib('protocolTruthFeed.ts');
  const seam = await loadLib('assistantProtocolSeam.ts');
  const guards = await loadLib('skillNameGuards.ts');
  return {
    feed,
    seam,
    isPlaceholder: guards.isPlaceholderSkillName,
    idToName: loadSkillIdToName(),
    confNames: loadConfNames(),
  };
}

function loadSkillIdToName(): Map<string, string> {
  const out = new Map<string, string>();
  // ① 图鉴基底（可能落后一版 / 缺行）
  const raw = readDataFile('skills.json');
  if (raw) {
    const d = JSON.parse(raw);
    const rows: any[] = Array.isArray(d) ? d : (d.skills ?? []);
    for (const s of rows) {
      if (s?.name) out.set(String(s.game_skill_id ?? s.id), s.name);
    }
  }
  // ② 游戏 SKILL_CONF 全量表（ADR-349：补齐图鉴缺行 + 官方名，例 7070290 过山车）
  const gc = readDataFile('skills_game_conf.json');
  if (gc) {
    try {
      const rows = JSON.parse(gc)?.skills ?? {};
      for (const [id, row] of Object.entries<any>(rows)) {
        if (typeof row?.name === 'string' && row.name) out.set(String(id), row.name);
      }
    } catch { /* 坏文件不阻断断言 */ }
  }
  // ③ 官方别名基线（与产品显示面同源：`PROTOCOL_BUILTIN_SKILL_NAMES` 优先级最高）
  const al = readDataFile('skill_id_alias.json');
  if (al) {
    try {
      const aliases = JSON.parse(al)?.aliases ?? {};
      for (const [id, n] of Object.entries<any>(aliases)) {
        if (typeof n === 'string' && n) out.set(String(id), n);
      }
    } catch { /* 同上 */ }
  }
  return out;
}

/** 图鉴 conf → 全部已知名字变体（pets.json `forms[].game_base_conf_id` → pet_name/form_name）。 */
function loadConfNames(): Map<number, string[]> {
  const raw = readDataFile('pets.json');
  const out = new Map<number, string[]>();
  if (!raw) return out;
  const d = JSON.parse(raw);
  const pets: any[] = Array.isArray(d) ? d : (d.pets ?? []);
  for (const p of pets) {
    for (const f of p?.forms ?? []) {
      const conf = f?.game_base_conf_id;
      if (typeof conf !== 'number') continue;
      const names = out.get(conf) ?? [];
      for (const n of [f.pet_name ?? p.name, f.form_name]) {
        if (typeof n === 'string' && n && !names.includes(n)) names.push(n);
      }
      out.set(conf, names);
    }
  }
  return out;
}

function whitelistNames(json: unknown): string[] {
  if (typeof json !== 'string' || !json) return [];
  try {
    const arr = JSON.parse(json);
    if (!Array.isArray(arr)) return [];
    const out: string[] = [];
    for (const pair of arr) {
      if (Array.isArray(pair)) for (const n of pair) if (typeof n === 'string' && n) out.push(n);
    }
    return out;
  } catch {
    return [];
  }
}

/** 回放一局：tick 流 → seam.applyProtocolFeed + pollProtocolTruthNow，返回六类检查结果。 */
export async function replayOneGame(
  mods: Modules,
  file: string,
  prevEnemyNames: string[],
): Promise<{ enemyNames: string[]; report: GameReport }> {
  const { feed, seam } = mods;
  const lines = fs.readFileSync(file, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l));
  const gameLine = lines.find((l) => l.type === 'game');
  const facts: Facts = gameLine?.facts ?? { enterLineup: null, rosters: [], turns: [], castEvents: [], deaths: [] };
  const ticks: Tick[] = lines.filter((l) => l.type === 'tick');

  // 新局边界：live 由 Tauri 事件触发；回放手动触发同款 handler + seam 复位。
  for (const h of (globalThis as any).__PANEL_REPLAY_LISTENERS?.get('loy:protocol:new-game') ?? []) {
    try { h(); } catch { /* live 侧 handler 亦有自兜底 */ }
  }
  seam.resetProtocolSeam({ dropStarterLineup: true });

  // 0x3bc 首发/0x1316 白名单（本局协议事实，供闭集联立；不取自被测态）——回放前静态预扫。
  const starter = { my: new Set<string>(), enemy: new Set<string>() };
  for (const tick of ticks) {
    for (const p of tick.payloads ?? []) {
      if (p?.kind === 'starter_lineup' || p?.kind === 'lineup_whitelist') {
        for (const n of whitelistNames(p.myWhitelistJson)) starter.my.add(n);
        for (const n of whitelistNames(p.enemyWhitelistJson)) starter.enemy.add(n);
      }
    }
  }

  // ★身份锚预置（见 preseedIdentityAnchor 头注释——无锚 ⇒ judgeMyPlayerId 多组选错 ⇒ 假串侧）。
  const win = (globalThis as any).window;
  const anchored = win?.localStorage
    ? preseedIdentityAnchor(win.localStorage, facts, starter.my, mods.confNames)
    : null;

  for (const tick of ticks) {
    (globalThis as any).__PANEL_REPLAY_NOW = Math.floor((tick.tWallUs ?? 0) / 1000);
    const ans = tick.answers ?? {};
    (globalThis as any).__PANEL_REPLAY_INVOKE = (cmd: string, _args: unknown) => {
      const a = ans[cmd];
      if (a && a.ok !== undefined) return a.ok;
      if (
        cmd === 'assistant_panel_snapshot' || cmd === 'assistant_battle_truth_snapshot' ||
        cmd === 'manual_corrections_get' || cmd === 'load_assistant_own_identity' ||
        cmd === 'assistant_battle_truth_vision_evidence' ||
        cmd === 'assistant_battle_truth_vision_conflict'
      ) return null;
      throw new Error(`panel-replay: ${cmd} 本 tick 无答案`);
    };
    for (const p of tick.payloads ?? []) {
      try { seam.applyProtocolFeed(p); } catch { /* 与 live 一致：单帧异常不中断会话 */ }
    }
    await feed.pollProtocolTruthNow();
  }

  return collectChecks(mods, facts, starter, path.basename(file, '.jsonl'), prevEnemyNames, anchored);
}

type Closures = { my: Set<string>; enemy: Set<string>; known: boolean; myPid: number | null };

/** 闭集完整性（2026-11-14 误报修正）：wrongSide 类判据只在**两侧闭集都 ≥5 名**时才可判
 *——敌侧 roster 渐进到达/部分无名时闭集残缺，「名字 ∈ 我方闭集」不构成串侧证据
 *（双方都可有同名种；我曾据此把「敌方名单含同名种」误报成串侧 69 条，实为断言器 bug）。 */
function sideComplete(c: Closures, side: 'my' | 'enemy'): boolean {
  return (side === 'my' ? c.my : c.enemy).size >= 5;
}

function buildClosures(facts: Facts, starter: { my: Set<string>; enemy: Set<string> }, confNames: Map<number, string[]>): Closures {
  const my = new Set<string>();
  const enemy = new Set<string>();
  const addConf = (set: Set<string>, conf: number | null | undefined) => {
    if (typeof conf === 'number') for (const n of confNames.get(conf) ?? []) set.add(n);
  };
  const enter = facts.enterLineup;
  const enterOk = enter?.applicable === true;
  if (enterOk) {
    for (const r of enter?.my ?? []) { if (r.name) my.add(r.name); addConf(my, r.baseConfId); }
    for (const r of enter?.enemy ?? []) { if (r.name) enemy.add(r.name); addConf(enemy, r.baseConfId); }
  }
  for (const n of starter.my) my.add(n);
  for (const n of starter.enemy) enemy.add(n);

  // roster 两组 → 名字集（conf→图鉴名）。
  const groups = new Map<number, { names: Set<string>; confs: Set<number> }>();
  for (const row of facts.rosters) {
    if (typeof row?.playerId !== 'number') continue;
    const g = groups.get(row.playerId) ?? { names: new Set<string>(), confs: new Set<number>() };
    g.confs.add(row.confId);
    for (const n of confNames.get(row.confId) ?? []) g.names.add(n);
    groups.set(row.playerId, g);
  }
  // 我方组：与（0x1316 我方 conf ∪ 首发名）重合 ≥2 的组；并列/不足 ⇒ null 不猜。
  const myConfs = new Set((enterOk ? enter?.my ?? [] : []).map((r) => r.baseConfId).filter((c): c is number => c != null));
  let myPid: number | null = null;
  let best = 0;
  let tie = false;
  for (const [pid, g] of groups) {
    let hit = 0;
    for (const c of g.confs) if (myConfs.has(c)) hit += 1;
    for (const n of g.names) if (my.has(n)) hit += 1;
    if (hit > best) { best = hit; myPid = pid; tie = false; } else if (hit === best && hit > 0) { tie = true; }
  }
  if (best < 2 || tie) myPid = null;
  if (myPid != null) {
    for (const [pid, g] of groups) for (const n of g.names) (pid === myPid ? my : enemy).add(n);
  }
  const known = (enterOk && my.size > 0 && enemy.size > 0) || (myPid != null && groups.size >= 2 && enemy.size > 0);
  return { my, enemy, known, myPid };
}

/**
 * ★身份锚预置（2026-11-14 假串侧根因修）：断言器进程没有实机的跨局 localStorage
 * `myPlayerId` 历史 ⇒ 无锚环境下 `judgeMyPlayerId` 在多组 roster（两个对手 id + pid0
 * 组）会选错 ⇒ TS 敌名单临时变成我方队 ⇒ 69 条假串侧（实测局 ledger_1794181172891
 * TS 终值全程敌方，假报实为锚缺）。等价实机语义 = 用**地面真值**（本局事实联立的
 * myPid，与 buildClosures 同判据）预置锚。无 0x1316 的局用 starter 名匹配（≥2 且唯一）。
 */
export function preseedIdentityAnchor(
  storage: { setItem: (k: string, v: string) => void },
  facts: Facts,
  starterMy: ReadonlySet<string>,
  confNames: Map<number, string[]>,
): number | null {
  const pid = deriveMyPid(facts, starterMy, confNames);
  if (pid != null) {
    storage.setItem('loyshowdown_desktop_assistant.myPlayerId', String(pid));
  }
  return pid;
}

/** 与 buildClosures 同判据的 myPid 单独推导（供锚预置与闭集共用，不造第二口径）。 */
function deriveMyPid(facts: Facts, starterMy: ReadonlySet<string>, confNames: Map<number, string[]>): number | null {
  const enter = facts.enterLineup;
  const enterOk = enter?.applicable === true;
  const myNames = new Set<string>(starterMy);
  if (enterOk) for (const r of enter?.my ?? []) if (r.name) myNames.add(r.name);
  const myConfs = new Set((enterOk ? enter?.my ?? [] : []).map((r) => r.baseConfId).filter((c): c is number => c != null));
  const groups = new Map<number, { names: Set<string>; confs: Set<number> }>();
  for (const row of facts.rosters) {
    if (typeof row?.playerId !== 'number') continue;
    const g = groups.get(row.playerId) ?? { names: new Set<string>(), confs: new Set<number>() };
    g.confs.add(row.confId);
    for (const n of confNames.get(row.confId) ?? []) g.names.add(n);
    groups.set(row.playerId, g);
  }
  let myPid: number | null = null;
  let best = 0;
  let tie = false;
  for (const [pid, g] of groups) {
    let hit = 0;
    for (const c of g.confs) if (myConfs.has(c)) hit += 1;
    for (const n of g.names) if (myNames.has(n)) hit += 1;
    if (hit > best) { best = hit; myPid = pid; tie = false; } else if (hit === best && hit > 0) { tie = true; }
  }
  return best >= 2 && !tie ? myPid : null;
}

function collectChecks(
  mods: Modules,
  facts: Facts,
  starter: { my: Set<string>; enemy: Set<string> },
  ledgerId: string,
  prevEnemyNames: string[],
  anchoredPid: number | null = null,
): { enemyNames: string[]; report: GameReport } {
  const { feed, isPlaceholder, idToName, confNames } = mods;
  const placeholder = mkCheck();
  const crossSide = mkCheck();
  // ADR-359 口径注记：`boardOrder` **不是**「面板号位板 vs 协议」——它比的是
  // `getProtocolEquippedNamesForSlot`（协议 getter）与账本 facts 的 `equippedIds`，
  // 用来守「协议侧 getter/槽基/名字解析」的一致性。真正的面板板对拍在
  // `assistantBattleMirror.getSkillBoardAuditSnapshot`（live 审计）。
  const boardOrder = mkCheck();
  const deathsClosure = mkCheck();
  const castClosure = mkCheck();
  const crossGame = mkCheck();
  // 2026-11-14 用户实机反馈「回合动态精灵错/技能错」后补的第四类判据：**逐条施放对拍**
  //（六类闭集不变量只查成员归属，查不出「本侧 A 的招记到本侧 B 头上」「id→名映射错」）。
  // 地面真值 = perform et=1 事件（skillId + actorSlot（簇编码 1..6/401..406，约 9% 填充）
  // + actorPlayerId）；pet 期望 = 簇 → roster 行 → conf 全部已知名变体；技能名期望 = idToName。
  const castAccuracy = mkCheck();
  const castSideOnly = mkCheck(); // 只能判侧别（actorSlot 缺席）的施放数

  const { my, enemy, known, myPid } = buildClosures(facts, starter, confNames);
  const wrongSide = (name: string, side: 'my' | 'enemy') => {
    // 前置：两侧闭集完整（残缺侧判不出「越界」，只会误报同名种——见 sideComplete 注释）。
    if (!sideComplete({ my, enemy, known, myPid } satisfies Closures, 'my')
      || !sideComplete({ my, enemy, known, myPid } satisfies Closures, 'enemy')) {
      return null;
    }
    const own = side === 'my' ? my : enemy;
    const opp = side === 'my' ? enemy : my;
    return opp.has(name) && !own.has(name);
  };

  // ① 占位名零泄漏：号位名 + 回合动态行内技能名（全部局）。
  for (const side of ['my', 'enemy'] as const) {
    for (let slot = 1; slot <= 6; slot += 1) {
      const names: string[] = feed.getProtocolEquippedNamesForSlot(side, slot) ?? [];
      for (const n of names) {
        placeholder.measured += 1;
        if (isPlaceholder(n)) note(placeholder, `${side}槽${slot} 号位名「${n}」为占位/研发代号`);
      }
    }
  }
  const rounds: any[] = feed.getRoundHistory() ?? [];
  for (const round of rounds) {
    for (const a of round.actions ?? []) {
      const m = (a.text ?? '').match(/【(.+?)】/);
      if (m && a.kind !== 'faint') {
        placeholder.measured += 1;
        if (isPlaceholder(m[1])) note(placeholder, `R${round.round} ${a.side} 行「${a.text}」技能名占位`);
      }
    }
  }

  const myNames: string[] = feed.getProtocolLineupNames('my') ?? [];
  const enemyNames: string[] = feed.getProtocolLineupNames('enemy') ?? [];
  const deathNames = {
    my: (feed.getProtocolDeathNamesBySide('my') ?? []) as string[],
    enemy: (feed.getProtocolDeathNamesBySide('enemy') ?? []) as string[],
  };

  if (known) {
    // ② 侧别闭集（串侧）——仅两侧闭集完整时可判（wrongSide=null=不可判不计测）。
    for (const n of myNames) { if (!n) continue; const w = wrongSide(n, 'my'); if (w === null) continue; crossSide.measured += 1; if (w) note(crossSide, `我方名单出现敌方成员「${n}」`); }
    for (const n of enemyNames) { if (!n) continue; const w = wrongSide(n, 'enemy'); if (w === null) continue; crossSide.measured += 1; if (w) note(crossSide, `敌方名单出现我方成员「${n}」`); }
    // ④ 阵亡错侧。
    for (const side of ['my', 'enemy'] as const) {
      for (const n of deathNames[side]) {
        const w = wrongSide(n, side);
        if (w === null) continue;
        deathsClosure.measured += 1;
        if (w) note(deathsClosure, `${side} 阵亡名「${n}」实属对侧`);
      }
    }
    // ⑤ 回合动态行归属错侧。
    for (const round of rounds) {
      for (const a of round.actions ?? []) {
        if (!a.pet || (a.side !== 'my' && a.side !== 'enemy')) continue;
        const w = wrongSide(a.pet, a.side);
        if (w === null) continue;
        castClosure.measured += 1;
        if (w) note(castClosure, `R${round.round} ${a.side} 行归属「${a.pet}」实属对侧`);
      }
    }
    // ⑥ 跨局残留：上一局敌方名出现在本局面板，且不属本局任一闭集。
    const surfaces = new Set<string>([...myNames, ...enemyNames, ...deathNames.my, ...deathNames.enemy]);
    for (const round of rounds) for (const a of round.actions ?? []) if (a.pet) surfaces.add(a.pet);
    for (const n of prevEnemyNames) {
      crossGame.measured += 1;
      if (surfaces.has(n) && !my.has(n) && !enemy.has(n)) note(crossGame, `上一局敌方「${n}」残留进本局面板`);
    }
  }

  // ⑦ 逐条施放对拍（2026-11-14 用户实机「回合动态精灵错/技能错」后补）：闭集类判据只查
  // 成员归属，查不出「本侧 A 的招记到本侧 B 头上」与「id→名映射错」。地面真值 = perform
  // et=1（skillId + actorPlayerId（判侧）+ actorSlot（簇编码 1..6/401..406，约 9% 填充））；
  // pet 期望 = 簇 → roster 行 → conf 全部已知名变体；技能名期望 = idToName。顺序贪心对齐。
  if (myPid != null && facts.castEvents.length) {
    const tsRows: Array<{ side: string; skillId: number; pet: string; name: string; round: number; kind: string }> = [];
    for (const round of rounds) {
      for (const a of round.actions ?? []) {
        if (typeof a.skillId === 'number' && a.skillId > 0 && (a.kind === 'skill' || a.kind === 'trait')) {
          const m = (a.text ?? '').match(/【(.+?)】/);
          tsRows.push({ side: a.side, skillId: a.skillId, pet: (a.pet ?? '').trim(), name: m ? m[1] : '', round: round.round, kind: a.kind });
        }
      }
    }
    const clusterPet = new Map<number, Set<string>>();
    for (const row of facts.rosters) {
      if (typeof row?.playerId !== 'number' || typeof row?.cluster !== 'number') continue;
      const names = clusterPet.get(row.cluster) ?? new Set<string>();
      for (const n of confNames.get(row.confId) ?? []) names.add(n);
      clusterPet.set(row.cluster, names);
    }
    let cursor = 0;
    for (const ev of facts.castEvents) {
      if (ev?.et !== 1 || typeof ev.skillId !== 'number') continue;
      const pid = typeof ev.actorPlayerId === 'number' ? ev.actorPlayerId : null;
      const expectedSide = pid == null ? null : (pid === myPid ? 'my' : 'enemy');
      const cluster = typeof ev.actorSlot === 'number' ? ev.actorSlot : null;
      let idx = -1;
      for (let k = cursor; k < tsRows.length; k += 1) {
        if (tsRows[k].skillId === ev.skillId) { idx = k; break; }
      }
      if (idx < 0) {
        castAccuracy.measured += 1;
        note(castAccuracy, `#${ev.skillId}（${idToName.get(String(ev.skillId)) ?? '?'}）协议有施放、面板无行`);
        continue;
      }
      cursor = idx + 1;
      const row = tsRows[idx];
      castAccuracy.measured += 1;
      if (expectedSide && row.side !== expectedSide) {
        note(castAccuracy, `R${row.round} #${ev.skillId}「${row.name}」侧别错：协议=${expectedSide} 面板=${row.side}（行文 ${row.pet}）`);
      }
      const expectedName = idToName.get(String(ev.skillId));
      if (expectedName && row.name && row.name !== expectedName && row.name !== `应对！${expectedName}`) {
        note(castAccuracy, `R${row.round} 技能名错：#${ev.skillId} 协议=「${expectedName}」 面板=「${row.name}」`);
      }
      if (cluster != null && clusterPet.has(cluster) && row.pet) {
        const expect = clusterPet.get(cluster)!;
        if (!expect.has(row.pet)) {
          note(castAccuracy, `R${row.round} #${ev.skillId}「${row.name}」精灵错：协议簇${cluster}（${[...expect].slice(0, 3).join('/')}）面板=${row.pet}`);
        }
      } else if (cluster == null) {
        castSideOnly.measured += 1;
      }
    }
  }

  // ③ 号位序 = 协议 equippedIds 序（最近一帧带池的回合；需判出我方组）。
  // ★槽序口径（2026-11-14 修正断言器）：TS 的槽序 = **0x3bc 首发界面序**（产品代码
  // ADR-132 P1c 明写「簇序 ≠ 槽序」）；旧断言按簇升序排期望 ⇒ 期望整体错位（曾产出
  // 304 条假违例）。期望槽序改为：首发名 → 按名匹配 roster 行 → 该行簇 → equippedIds；
  // 首发缺席的局才退回簇升序（并只在与 TS 取面同序时才可比）。
  const lastPoolsTurn = [...facts.turns].reverse().find((t) => t.skill_pools);
  if (lastPoolsTurn?.skill_pools && myPid != null) {
    let pools: any[] = [];
    try { pools = JSON.parse(lastPoolsTurn.skill_pools); } catch { /* 事实残缺则跳过 */ }
    const rows = facts.rosters.filter((r) => r.playerId != null);
    for (const side of ['my', 'enemy'] as const) {
      const sideRows = rows.filter((r) => (side === 'my') === (r.playerId === myPid));
      const starterSide = side === 'my' ? starter.my : starter.enemy;
      // 槽序：首发名匹配（名→行）；匹配不上的槽位跳过（不可判，不硬比）。
      const slotClusters: Array<number | null> = [];
      for (let s = 0; s < 6; s += 1) {
        const want = [...starterSide][s];
        if (!want) { slotClusters.push(null); continue; }
        const row = sideRows.find((r) => {
          const names = confNames.get(r.confId) ?? [];
          return names.includes(want);
        });
        slotClusters.push(row ? row.cluster : null);
      }
      slotClusters.forEach((cluster, idx) => {
        if (cluster == null) return;
        const pool = pools.find((p) => p.cluster === cluster);
        if (!pool?.equippedIds?.length) return;
        const expected = pool.equippedIds.map((id: number) => idToName.get(String(id)) ?? `#${id}`);
        // ★ ADR-359：产品 getter 是 **0 基**（`slot 0..5`，见 getProtocolClusterForSlot）。
        // 旧实现先试 1 基再试 0 基 ⇒ 系统性把 idx+1 的面当本槽，制造大量假阳性。
        // 现口径：先按 0 基取；0 基为空才用 1 基**诊断**（并显式记一条槽基错位）。
        const got0: string[] = feed.getProtocolEquippedNamesForSlot(side, idx) ?? [];
        const got1: string[] = got0.length ? [] : (feed.getProtocolEquippedNamesForSlot(side, idx + 1) ?? []);
        const got = got0.length ? got0 : got1;
        if (!got.length) return;
        boardOrder.measured += 1;
        if (!got0.length && got1.length) {
          note(boardOrder, `${side}槽${idx + 1} 槽基错位：0 基为空、1 基有面（getter 与调用方口径不一致）`);
        }
        if (JSON.stringify(got) !== JSON.stringify(expected)) {
          note(boardOrder, `${side}槽${idx + 1} 号位 ${got.join('，')} ≠ 协议 ${expected.join('，')}`);
        }
      });
    }
  }

  return {
    enemyNames: known ? [...enemy] : [],
    report: {
      ledgerId,
      closureKnown: known,
      myPid,
      anchoredPid,
      roundsObserved: rounds.length,
      lineupMyNames: myNames,
      lineupEnemyNames: enemyNames,
      lineupMy: myNames.length,
      lineupEnemy: enemyNames.length,
      placeholder,
      crossSide,
      boardOrder,
      deathsClosure,
      castClosure,
      crossGame,
      castAccuracy,
      castSideOnlyCount: castSideOnly.measured,
    },
  };
}
