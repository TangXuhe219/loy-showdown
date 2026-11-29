/**
 * 战斗补丁通道（5B-5 · 对齐 Flutter counter_skill_patch_applier.dart / mapping_patch_applier.dart）
 *
 * 服务端契约（core/battle-server/src/mapping_patch.rs，P0-7）：
 * - WS `/ws/notifications?token=`：服务端实时推送 `mapping_patch` / `counter_skill_patch`；
 *   心跳为文本/JSON `{"type":"ping"}` → 回 `{"type":"pong"}`（与战斗 /ws 的 req_ping 契约不同）
 * - GET `/api/counter-skills`：公开权威清单 `{version,count,counter_skills:[{id,name,description}]}`
 *
 * 双通道互补（对齐 Flutter 用户确认 2026-07-30 语义）：
 * - WS 补丁：在线客户端毫秒级即时生效
 * - 启动拉取：冷启动/断线重连后从权威清单覆盖（本端简化为全量覆盖 authoritative 视图）
 *
 * 幂等性（对齐 Flutter app_meta 记录）：
 * - counter_skill_patch：`report:{report_id}:{action}`（remove 必带 report_id）/ `game:{gid}:{action}` 兜底
 * - mapping_patch：按 `pack_version` 去重（缺省时仅会话内去重）
 * - 已应用键与中和集持久化 localStorage（对齐 app_meta）；added 仅内存，启动拉取覆盖
 *
 * 内存合并落点（Web 无本地 DB，等价物为 game id 边界）：
 * - skill/pet 映射（unknown/wrong 场景）→ `resolveMappedGameSkillId()` /
 *   `resolveMappedGamePetId()`：阵容码导入反查（lineupCodeService；对齐参考端
 *   MappingPatchApplier 直改映射表后所有查表天然可见的语义）。战报不消费：
 *   skill_name 由服务端事件自带，参考端 battle_event_mapper.dart 亦无补丁层消费
 * - 应对技能视图 → `getCounterSkillView()`：阵容码导入 isCounter 友好警告
 *   （对齐 lineup_code_provider.dart:972）；视图口径 = 权威清单 − 中和 + 内存新增
 *
 * 挂载：App 根 `<BattlePatchChannel />`（登录态自启，桌面经 @web alias 自动继承）。
 * ✅ L1-012（WS 边界收敛）、勿动 formationTemplates.ts（Mimosa 误报黑名单）故落 lib/ 新文件
 */
import { useEffect } from 'react';
import client from '../api/client';
import { authApi } from '../api/auth';
import { fetchMappingCorrections } from '../api/mappingCorrections';
import { loadPetAliases } from '../data/petAliasStore';
import { wsBaseUrl } from '../data/battleWs';
import { getAccessToken, useAuthStore } from '../stores/authStore';

// ───────────────────────── 补丁消息契约（服务端 mapping_patch.rs） ─────────────────────────

/** 应对技能清单补丁（对齐 Dart CounterSkillPatchEvent） */
export interface CounterSkillPatchMsg {
  type: 'counter_skill_patch';
  action: 'remove' | 'add';
  game_skill_id: number;
  name?: string;
  description?: string;
  reason?: string;
  report_id?: number;
  pack_version?: string;
}

/** 映射补丁（对齐 Dart MappingPatchEvent；mapping_type=skill/pet，scenario=unknown/wrong） */
export interface MappingPatchMsg {
  type: 'mapping_patch';
  mapping_type?: 'skill' | 'pet';
  scenario?: 'unknown' | 'wrong';
  name?: string;
  old_game_id?: number;
  new_game_id?: number;
  mapped_name?: string;
  cleared_game_id?: number;
  pack_version?: string;
}

/**
 * 映射手动更正消息（ADR-057）：服务端多方验证晋升（≥3 登录账号指认同目标）时广播。
 * 独立消息类型——未升级客户端在 switch default 忽略，不会误当 game→game 重映射消费。
 *
 * ADR-066 D3：`status='disputed'` = 争议降级广播（两边各有 ≥2 账号指认不同目标）→
 * 客户端**移除**该 game id 的有效映射并登记争议（导入侧回退按名兜底 + 冲突询问）。
 */
export interface MappingCorrectionMsg {
  type: 'mapping_correction';
  mapping_type?: 'skill' | 'pet';
  old_game_id?: number;
  target_form_uid?: string;
  target_skill_uid?: string;
  target_name?: string;
  /** active（缺省，生效/竞争改写）| removed（无有效票，已撤下）。 */
  status?: 'active' | 'removed';
  /** 行更新时间（LWW 版本比较：旧消息不得覆盖新落地的映射）。 */
  updated_at?: string;
  /** 来源（'workbench' = 管理端工作台直写；客户端仅日志用）。 */
  source?: string;
}

// ───────────────────────── 持久化（localStorage，对齐 app_meta） ─────────────────────────

const STORAGE_KEY = 'loy.battle_patch.v1';

interface PersistedState {
  /** 已中和的应对技能 game_skill_id（remove 补丁结果，冷启动恢复） */
  neutralized: number[];
  /** 已应用的 counter 补丁幂等键 */
  appliedCounter: string[];
  /** 已应用的 mapping 补丁 pack_version */
  appliedMapping: string[];
}

function loadPersisted(): PersistedState {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return { neutralized: [], appliedCounter: [], appliedMapping: [] };
    const p = JSON.parse(raw) as Partial<PersistedState>;
    return {
      neutralized: Array.isArray(p.neutralized) ? p.neutralized.filter((n) => typeof n === 'number') : [],
      appliedCounter: Array.isArray(p.appliedCounter) ? p.appliedCounter : [],
      appliedMapping: Array.isArray(p.appliedMapping) ? p.appliedMapping : [],
    };
  } catch {
    // 损坏记录按空态处理（下次写入覆盖）
    return { neutralized: [], appliedCounter: [], appliedMapping: [] };
  }
}

let persisted: PersistedState = loadPersisted();

function savePersisted(): void {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(persisted));
  } catch {
    // 存储不可用（隐私模式等）时降级为会话内幂等
  }
}

// ───────────────────────── 内存合并层（模块级注册表） ─────────────────────────

/** 已中和应对技能 id（remove 补丁 + skill 映射防御性中和） */
const neutralized = new Set<number>(persisted.neutralized);
/** 内存新增应对技能（add 补丁；不持久化，启动拉取覆盖） */
const addedCounter = new Map<number, { id: number; name: string; description: string }>();
/** 启动拉取的权威应对技能清单 */
const authoritative = new Map<number, { id: number; name: string; description: string }>();
/** 技能 game id 重映射（old/cleared → new） */
const skillRemaps = new Map<number, number>();
/** 精灵 game_base_conf_id 重映射 */
const petRemaps = new Map<number, number>();
/** 映射手动更正·精灵（ADR-057）：game_base_conf_id → 权威库 form_uid（多方验证晋升后生效） */
const petCorrections = new Map<number, { formUid: string; name: string }>();
/** 映射手动更正·技能（ADR-057）：game_skill_id → 权威库 skill_uid */
const skillCorrections = new Map<number, { skillUid: string; name: string }>();
/**
 * 争议中的映射（ADR-066 D3）：`${type}:${gameId}` 集合。
 * 争议 ⇒ 该 game id 不采用任何映射（导入侧回退按名兜底 + 冲突询问），防止分歧结论被静默应用。
 */
const disputedCorrections = new Set<string>();
/** 本人票（ADR-066 D1 分级生效）：`${type}:${gameId}` → 我的目标（用于冲突询问判定） */
const mineCorrections = new Map<string, { targetUid: string; name: string }>();
/**
 * 清单时间戳（ADR-066 D1）：`${type}:${gameId}:global|mine` → `updated_at`。
 * 「我的票更晚 ⇒ 已就裁决过冲突 ⇒ 静默采用我的；全局被更新（更晚）⇒ 重新询问」。
 */
const mineUpdatedAt = new Map<string, string>();
/** 更正清单版本（启动拉取幂等；WS 晋升即时更新内存，版本键下次拉取对齐） */
let correctionsVersion = '';
/** 会话内已应用 mapping 版本（补丁缺 pack_version 时的兜底去重） */
const sessionAppliedVersions = new Set<string>();

/** counter 补丁幂等键（对齐 Flutter _buildDedupKey：有 report_id 用 report 键） */
function counterDedupKey(reportId: number | undefined, action: string, gameSkillId: number): string {
  return reportId != null ? `report:${reportId}:${action}` : `game:${gameSkillId}:${action}`;
}

/** 应用应对技能补丁（返回是否实际应用；false=参数缺失/幂等跳过） */
export function applyCounterSkillPatch(patch: CounterSkillPatchMsg): boolean {
  const { action, game_skill_id: gid } = patch;
  if ((action !== 'remove' && action !== 'add') || typeof gid !== 'number') return false;
  const key = counterDedupKey(patch.report_id, action, gid);
  if (persisted.appliedCounter.includes(key)) return false;
  if (action === 'remove') {
    // 中和：下次阵容码导入 isCounter(gid)=false（对齐 CounterSkillRegistry.neutralize，持久化）
    neutralized.add(gid);
    addedCounter.delete(gid);
    authoritative.delete(gid);
  } else {
    // add：仅内存层（对齐 addCounterSkill），同时清除可能存在的中和状态
    neutralized.delete(gid);
    addedCounter.set(gid, { id: gid, name: patch.name ?? '', description: patch.description ?? '' });
  }
  persisted.appliedCounter.push(key);
  persisted.neutralized = [...neutralized];
  savePersisted();
  return true;
}

/** 应用映射补丁（对齐 MappingPatchApplier 按 scenario 分发的 Web 内存等价实现） */
export function applyMappingPatch(patch: MappingPatchMsg): boolean {
  const version = typeof patch.pack_version === 'string' ? patch.pack_version : null;
  if (version) {
    // 按 pack_version 幂等（对齐 Flutter applied_mapping_patches）
    if (persisted.appliedMapping.includes(version)) return false;
  } else if (patch.pack_version !== undefined) {
    return false; // 非字符串 pack_version 视为脏数据
  } else if (sessionAppliedVersions.has('__anon__')) {
    // 无版本补丁：会话内只应用一次（无法跨会话幂等，冷启动由清单拉取兜底）
    return false;
  }
  const mtype = patch.mapping_type ?? 'skill';
  const { new_game_id: newId } = patch;
  if (typeof newId !== 'number') return false;
  if (mtype === 'pet') {
    // 精灵映射：单向赋值 old→new（game_base_conf_id 边界）
    if (typeof patch.old_game_id === 'number') petRemaps.set(patch.old_game_id, newId);
  } else if (patch.scenario === 'wrong') {
    // 错误映射：clear 旧绑定（cleared_game_id）→ 重指到 new（对齐双向调整的终态）
    if (typeof patch.cleared_game_id === 'number') skillRemaps.set(patch.cleared_game_id, newId);
  } else {
    // 未知映射（scenario 缺省向后兼容）：单向赋值 old→new
    if (typeof patch.old_game_id === 'number') skillRemaps.set(patch.old_game_id, newId);
  }
  // 防御性中和过时应对技能条目（对齐 MappingPatchApplier 通用后续处理）
  neutralized.add(newId);
  addedCounter.delete(newId);
  authoritative.delete(newId);
  persisted.neutralized = [...neutralized];
  if (version) persisted.appliedMapping.push(version);
  else sessionAppliedVersions.add('__anon__');
  savePersisted();
  return true;
}

// ───────────────────────── 消费入口（game id 边界查询） ─────────────────────────

/** 技能 game id 经映射表解析（未命中原样返回；阵容码/战报/teamSync 边界消费） */
export function resolveMappedGameSkillId(gameSkillId: number): number {
  return skillRemaps.get(gameSkillId) ?? gameSkillId;
}

/** 精灵 game_base_conf_id 经映射表解析（未命中原样返回） */
export function resolveMappedGamePetId(gamePetId: number): number {
  return petRemaps.get(gamePetId) ?? gamePetId;
}

/**
 * 应用一条映射手动更正（启动拉取 / WS 广播 / 本地乐观生效共用）。
 *
 * 2026-10-27「首条即全局 + 后来者竞争」：`disputed` 不再等同于「撤下映射」——全局目标由
 * 服务端按最新票（LWW）决定，disputed 只是「我的票与现行全局不一致」的标记，用于生成询问行；
 * 若在此删掉全局，持少数派票的用户会看不到现行映射（旧实现与 ADR-066「少数派仍应询问」矛盾）。
 */
function applyCorrectionEntry(
  mappingType: 'skill' | 'pet',
  gameId: number,
  targetFormUid: string | null,
  targetSkillUid: string | null,
  targetName: string,
  status: 'active' | 'disputed' = 'active',
): void {
  if (status === 'disputed') {
    disputedCorrections.add(`${mappingType}:${gameId}`);
    return; // 保留现行全局映射（LWW 胜者），只登记「我的票与之相左」
  }
  disputedCorrections.delete(`${mappingType}:${gameId}`);
  if (mappingType === 'pet' && targetFormUid) {
    petCorrections.set(gameId, { formUid: targetFormUid, name: targetName });
  } else if (mappingType === 'skill' && targetSkillUid) {
    skillCorrections.set(gameId, { skillUid: targetSkillUid, name: targetName });
  }
}

/** 撤下一条映射（服务端已无有效票 / 管理端删除） */
function removeCorrectionEntry(mappingType: 'skill' | 'pet', gameId: number): void {
  disputedCorrections.delete(`${mappingType}:${gameId}`);
  if (mappingType === 'pet') petCorrections.delete(gameId);
  else skillCorrections.delete(gameId);
}

/**
 * 应用 WS `mapping_correction` 消息（生效 / 竞争改写 / 撤下实时生效；非契约形状返回 false）。
 *
 * 版本比较（LWW）：消息带 `updated_at` 且本地已落地更晚的版本 → 丢弃，防乱序消息回退映射。
 */
export function applyMappingCorrection(msg: MappingCorrectionMsg): boolean {
  const gameId = msg.old_game_id;
  if (typeof gameId !== 'number') return false;
  const mappingType = msg.mapping_type ?? 'skill';
  if (msg.status === 'removed') {
    removeCorrectionEntry(mappingType, gameId);
    mineUpdatedAt.delete(`${mappingType}:${gameId}:global`);
    return true;
  }
  const formUid = typeof msg.target_form_uid === 'string' ? msg.target_form_uid : null;
  const skillUid = typeof msg.target_skill_uid === 'string' ? msg.target_skill_uid : null;
  const targetName = typeof msg.target_name === 'string' ? msg.target_name : '';
  // 目标字段与类型不匹配（契约脏数据）→ 不应用
  if (mappingType === 'pet' && !formUid) return false;
  if (mappingType === 'skill' && !skillUid) return false;
  const key = `${mappingType}:${gameId}`;
  if (typeof msg.updated_at === 'string' && msg.updated_at) {
    const known = mineUpdatedAt.get(`${key}:global`);
    if (known && msg.updated_at < known) return false; // 乱序旧消息
    mineUpdatedAt.set(`${key}:global`, msg.updated_at);
  }
  applyCorrectionEntry(mappingType, gameId, formUid, skillUid, targetName);
  return true;
}

/** 阵容码导入·精灵更正解析（精确 gameBaseConfId 未命中时消费；未命中返回 undefined） */
export function resolveCorrectedPet(gamePetId: number): { formUid: string; name: string } | undefined {
  return petCorrections.get(gamePetId);
}

/** 阵容码导入·技能更正解析（同上） */
export function resolveCorrectedSkill(gameSkillId: number): { skillUid: string; name: string } | undefined {
  return skillCorrections.get(gameSkillId);
}

/**
 * 启动/重连拉取更正清单（GET /api/mapping/corrections，公开端点）。
 *
 * ADR-066 D1 分级生效：`corrections`（global+active）全量覆盖有效映射；登录时把
 * **本人 personal 票**（`mine`）叠加——同目标直接生效（不打扰），我的票**更新更晚**
 * （= 已就裁决过冲突）也生效，否则保留全局值（由导入侧生成冲突询问行，不静默取一方）。
 * 失败保留现状静默。
 */
export async function fetchCorrectionSnapshot(): Promise<boolean> {
  const snapshot = await fetchMappingCorrections();
  if (!snapshot) return false;
  const { corrections: list, mine } = snapshot;
  petCorrections.clear();
  skillCorrections.clear();
  disputedCorrections.clear();
  mineCorrections.clear();
  mineUpdatedAt.clear();
  for (const c of list) {
    applyCorrectionEntry(
      c.correction_type,
      c.game_id,
      typeof c.target_form_uid === 'string' ? c.target_form_uid : null,
      typeof c.target_skill_uid === 'string' ? c.target_skill_uid : null,
      typeof c.target_name === 'string' ? c.target_name : '',
    );
    if (typeof c.updated_at === 'string') {
      mineUpdatedAt.set(`${c.correction_type}:${c.game_id}:global`, c.updated_at);
    }
  }
  for (const m of mine) {
    const key = `${m.correction_type}:${m.game_id}`;
    mineUpdatedAt.set(`${key}:mine`, m.updated_at);
    if (m.status !== 'active' && m.status !== 'disputed') continue; // disabled（已撤销）不生效
    const targetUid = m.correction_type === 'pet' ? m.target_form_uid : m.target_skill_uid;
    if (typeof targetUid !== 'string' || !targetUid) continue;
    mineCorrections.set(key, { targetUid, name: m.target_name });
    if (m.status === 'disputed') {
      // 2026-10-27：我的票与现行全局相左 —— 只登记（导入侧生成询问行），**不撤下全局**。
      applyCorrectionEntry(m.correction_type, m.game_id, null, null, '', 'disputed');
      continue;
    }
    const effectiveUid =
      m.correction_type === 'pet'
        ? petCorrections.get(m.game_id)?.formUid
        : skillCorrections.get(m.game_id)?.skillUid;
    const globalUpdated = mineUpdatedAt.get(`${key}:global`) ?? '';
    // 全局为准（LWW 已由服务端按最新票裁定）；仅当全局不存在（被撤下）时用本人票兜底，
    // 免得同一台设备在撤下瞬间丢掉自己刚提交的口径。
    if (!globalUpdated && !effectiveUid) {
      applyCorrectionEntry(
        m.correction_type,
        m.game_id,
        typeof m.target_form_uid === 'string' ? m.target_form_uid : null,
        typeof m.target_skill_uid === 'string' ? m.target_skill_uid : null,
        m.target_name,
      );
    }
  }
  correctionsVersion = `${list.length}`;
  return true;
}

/**
 * 冲突询问判定（ADR-066 D1/D4）：该 game id 的「我的票」与「现行生效映射」是否分歧。
 *
 * 返回非空 = 导入侧应生成**询问行**（保持映射 / 采用备注 / 手动指定三选一），不静默取一方。
 */
export function correctionConflictOf(
  mappingType: 'skill' | 'pet',
  gameId: number,
): { mineName: string; mineUid: string; effectiveName: string } | null {
  const mine = mineCorrections.get(`${mappingType}:${gameId}`);
  if (!mine) return null;
  const effective = mappingType === 'pet' ? petCorrections.get(gameId) : skillCorrections.get(gameId);
  const effectiveUid =
    mappingType === 'pet'
      ? (effective as { formUid: string } | undefined)?.formUid
      : (effective as { skillUid: string } | undefined)?.skillUid;
  if (!effectiveUid || effectiveUid === mine.targetUid) return null;
  return { mineName: mine.name, mineUid: mine.targetUid, effectiveName: effective?.name ?? '' };
}

/** 该 game id 是否处于争议中（ADR-066 D3；导入侧据此回退 + 询问） */
export function isCorrectionDisputed(mappingType: 'skill' | 'pet', gameId: number): boolean {
  return disputedCorrections.has(`${mappingType}:${gameId}`);
}

/** 当前更正清单版本（测试/诊断用） */
export function currentCorrectionVersion(): string {
  return correctionsVersion;
}

/**
 * 仅测试用：清空更正合并层。
 *
 * 更正层是模块级单例（进程内共享），同文件多用例会互相串扰——尤其「提交即本地乐观生效」
 * 后，前一用例落的票会让后一用例的同一 game id 不再缺失。测试在需要干净基线时显式调用。
 */
export function resetCorrectionsForTest(): void {
  petCorrections.clear();
  skillCorrections.clear();
  disputedCorrections.clear();
  mineCorrections.clear();
  mineUpdatedAt.clear();
  correctionsVersion = '';
}

/** 应对技能清单视图：权威清单 − 中和 + 内存新增（对齐 registry 快照语义） */
export function getCounterSkillView(): Array<{ id: number; name: string; description: string }> {
  const view: Array<{ id: number; name: string; description: string }> = [];
  for (const [id, info] of authoritative) {
    if (!neutralized.has(id)) view.push(info);
  }
  for (const [id, info] of addedCounter) {
    if (!neutralized.has(id) && !authoritative.has(id)) view.push(info);
  }
  return view;
}

/**
 * 启动/重连拉取权威清单（GET /api/counter-skills，公开端点）。
 * 成功全量覆盖 authoritative 视图；失败保留现状静默（客户端回退语义，对齐 Dart 启动拉取）。
 */
export async function fetchCounterSkillsSnapshot(): Promise<boolean> {
  try {
    const resp = await client.get('/counter-skills');
    const list = resp.data?.counter_skills;
    if (!Array.isArray(list)) return false;
    const next = new Map<number, { id: number; name: string; description: string }>();
    for (const entry of list) {
      if (entry && typeof entry.id === 'number' && typeof entry.name === 'string') {
        next.set(entry.id, { id: entry.id, name: entry.name, description: entry.description ?? '' });
      }
    }
    // 覆盖后剔除已中和项（remove 补丁先于清单修正的本地口径保留）
    for (const id of neutralized) next.delete(id);
    authoritative.clear();
    for (const [id, info] of next) authoritative.set(id, info);
    addedCounter.clear(); // 权威清单已覆盖内存 add（对齐「下次冷启动从服务端拉取覆盖」）
    return true;
  } catch {
    return false;
  }
}

// ───────────────────────── 通知 WS 通道（挂载组件） ─────────────────────────

/** 重连退避上限（毫秒，对齐 OnlineChannel 口径） */
const MAX_RECONNECT_MS = 30000;
/** 心跳间隔（30s）：发 {"type":"ping"}，服务端回 {"type":"pong"}（mapping_patch.rs 契约） */
const HEARTBEAT_INTERVAL_MS = 30000;
/** 活性阈值：45s 零入站判定半开，主动 close 走重连 */
const HEARTBEAT_STALE_MS = 45000;

// ───────────────────────── 拨号前 token 新鲜度（复用 battleWs.ts 先例，勿改其本体——归 W35） ─────────────────────────
// /ws/notifications 同样强制校验 token exp；本通道长驻 + 无限退避重连，页面挂载时
// 捕获的 token 15min 过期后会一直 401。因此每次拨号（初始+重连）前先确认新鲜度。

/** 临近过期阈值：剩余 <60s 视同过期，先刷新再拨号（对齐 battleWs 口径）。 */
const TOKEN_FRESH_MARGIN_MS = 60_000;

/** 解析 JWT exp（毫秒）；非标准 JWT（本地 stub token）或解析失败返回 null → 视为新鲜不拦截。 */
function tokenExpiresAtMs(token: string): number | null {
  const parts = token.split('.');
  if (parts.length !== 3) return null;
  try {
    const b64 = parts[1].replace(/-/g, '+').replace(/_/g, '/');
    const payload = JSON.parse(atob(b64 + '='.repeat((4 - (b64.length % 4)) % 4))) as { exp?: unknown };
    return typeof payload.exp === 'number' ? payload.exp * 1000 : null;
  } catch {
    return null;
  }
}

/**
 * 拨号前取新鲜 token：已过期/临近过期先借 client.ts 既有 401 刷新单飞换新
 * （与全局共用同一单飞，不建第二套刷新）；失败保留旧 token 继续拨号，由退避重连兜底。
 */
async function ensureFreshToken(current: string): Promise<string> {
  const exp = tokenExpiresAtMs(current);
  if (exp === null || exp - Date.now() > TOKEN_FRESH_MARGIN_MS) return current;
  try {
    await authApi.fetchMe();
  } catch {
    // 刷新失败不在此清会话（与 App 恢复分流同语义），回退旧 token 交重连兜底
  }
  return getAccessToken() ?? current;
}

/** 登录后常驻通知补丁通道（无 UI，纯副作用；App 根挂载一次） */
export default function BattlePatchChannel() {
  const loggedIn = useAuthStore((s) => s.account !== null);

  useEffect(() => {
    if (!loggedIn) return;
    let disposed = false;
    let retryMs = 2000;
    /** 当前连接（卸载时关闭；重连后由 connect 更新） */
    let currentWs: WebSocket | null = null;

    // 启动拉取权威清单（失败静默，WS 通道仍可用）
    void fetchCounterSkillsSnapshot();
    // ADR-057：启动拉取更正清单（global+active；补 mapping_patch 不持久化的冷启动缺口）
    void fetchCorrectionSnapshot();
    // ADR-129：启动拉取别名清单（公开端点，匿名亦可；补 `pet_alias` 广播不持久化的冷启动缺口）
    void loadPetAliases();

    let hadConnection = false;
    const connect = async () => {
      const current = getAccessToken();
      if (!current || disposed) return;
      const token = await ensureFreshToken(current);
      if (!token || disposed) return;
      const ws = new WebSocket(`${wsBaseUrl()}/ws/notifications?token=${encodeURIComponent(token)}`);
      currentWs = ws;
      ws.onopen = () => {
        // 断线期间可能错过更正广播（LWW 下全局可能已被改写或撤下）→ 重连即重拉快照对齐。
        // 首次连接由挂载时的 fetchCorrectionSnapshot 覆盖，不重复请求。
        if (hadConnection) void fetchCorrectionSnapshot();
        hadConnection = true;
      };
      let lastActivityAt = Date.now();
      const heartbeat = setInterval(() => {
        if (disposed || ws.readyState !== WebSocket.OPEN) return;
        if (Date.now() - lastActivityAt > HEARTBEAT_STALE_MS) {
          ws.close();
          return;
        }
        // 通知通道心跳契约：{"type":"ping"} → {"type":"pong"}（非战斗 /ws 的 req_ping）
        ws.send(JSON.stringify({ type: 'ping' }));
      }, HEARTBEAT_INTERVAL_MS);

      ws.onmessage = (ev) => {
        lastActivityAt = Date.now();
        try {
          const msg = JSON.parse(ev.data as string) as
            | CounterSkillPatchMsg
            | MappingPatchMsg
            | MappingCorrectionMsg
            | { type: string };
          switch (msg.type) {
            case 'counter_skill_patch':
              applyCounterSkillPatch(msg as CounterSkillPatchMsg);
              break;
            case 'mapping_patch':
              applyMappingPatch(msg as MappingPatchMsg);
              break;
            case 'mapping_correction':
              applyMappingCorrection(msg as MappingCorrectionMsg);
              break;
            // ADR-129：别名社区共识变化（晋升 / 冲突冻结）→ 重拉别名清单，刷新本地别名缓存
            case 'pet_alias':
              void loadPetAliases(true);
              break;
            default:
              break; // pong 等，仅续活性
          }
        } catch {
          // 契约外消息忽略，不阻断连接
        }
      };
      ws.onclose = () => {
        clearInterval(heartbeat);
        if (disposed) return;
        const delay = Math.min(retryMs, MAX_RECONNECT_MS);
        retryMs = Math.min(retryMs * 2, MAX_RECONNECT_MS);
        setTimeout(connect, delay);
      };
      ws.onerror = () => {
        ws.close(); // onclose 统一重连
      };
    };

    void connect();
    return () => {
      disposed = true;
      currentWs?.close(); // 触发其 onclose，disposed 已置位不再重连
      currentWs = null;
    };
  }, [loggedIn]);

  return null;
}
