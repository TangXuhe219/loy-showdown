/**
 * 队伍数据层（本地存储 + 常量）
 *
 * 对齐 Flutter team 模型的核心字段：
 * - 队伍：名称 + 6 槽位 + 共鸣魔法 + 标签 + 描述
 * - 槽位精灵：性格（30 选 1）+ 个体值（6 项 × 0/7/8/9/10，内部 ×6）+ 技能（最多 4 个）
 *
 * 持久化：localStorage（无账号系统前的本地方案；后续接服务端云同步）。
 * 桌面端（Tauri）：启动注入文件后端（save_teams/load_teams/delete_team，app_data_dir/teams.json
 * 为持久真相源，localStorage 作同步兜底镜像），见 desktop-app/src/lib/tauriTeamPersistence.ts。
 * Web 端不注入，行为完全不变。
 *
 * ✅ 符合 L1-001（数据层独立）、L1-008（存储 key 集中）
 */
import { safeStorage } from '../utils/safeStorage';
import { canonicalSkillGameId } from './skillNameFixes';
import { normalizeBallTypeKey } from './petBuildBalls';
// 纯类型导入（编译期擦除）：扫码交接携带完整解析结果，消费方无需重新解析。
// 与 lineupCodeService → teamStore 的既有类型依赖构成类型环，运行期无影响。
import type { LineupImportResult } from './lineupCodeService';
import type { TeamGamescriptJson } from './teamGamescript';

/** 个体值六维键（对齐 Flutter PetBuild.ivs 六项） */
export type IvStat = 'hp' | 'attack' | 'magicAttack' | 'defense' | 'magicDefense' | 'speed';

/** 个体值（内部存储 ×6 后的值：0 / 42 / 48 / 54 / 60；缺省项 = 未选中 0） */
export type SlotIvs = Partial<Record<IvStat, number>>;

/** 槽位精灵配置 */
export interface TeamSlotPet {
  familyId: number;
  name: string;
  iconUrl: string | null;
  /**
   * 形态 id（pet_forms.id；缺省 undefined = 主形态）。
   * 对齐 Flutter PetBuild.selectedFormUid/formIndex：多形态精灵可选形态（首领形态不可在阵容配置携带）。
   */
  formId?: number | null;
  /** 性格名（含修正说明，如"聪明 魔攻+ 物攻-"） */
  nature: string | null;
  /** 个体值加点（用户选 7/8/9/10 的项，内部 ×6；缺省 undefined = 未设置 → 战斗按满个体兜底） */
  ivs?: SlotIvs;
  /**
   * 血脉（对齐 Flutter Bloodline：null=无 / 'leader'=首领血脉 / 'type:fire'=系别血脉）。
   * 首领血脉仅首领形态精灵可设；系别血脉任意精灵可设任意属性。
   */
  bloodline?: string | null;
  /**
   * 咕噜球类型（对齐 Flutter BallType；仅「契约的形状」特性精灵可设，其余恒 null）。
   * 取值如 'normal'/'advanced'/'king'/'photo'/'change'/'aggressive'/'insulated'/'dark_star'/'net'/'beautiful'/'prism'。
   */
  ballType?: string | null;
  /** 技能 id 列表（最多 4，有序可重复；顺序 = 槽位顺序） */
  skills: number[];
  /**
   * 导入阵容码时保留的**原游戏精灵 ID**（`game_base_conf_id`，未做映射补丁改写）。
   * 导出阵容码时优先复用，保证「导入什么、导出什么」（ADR-065 D6，对齐 Android
   * `TeamSlot.gameBaseConfId`）；缺省 = 非码导入 → 回退图鉴反查。
   */
  gameBaseConfId?: number | null;
  /**
   * 导入阵容码时保留的**原游戏技能 ID**（4 槽，`null` = 码内该槽为空位）。
   * 本地映射缺失 / 按名兜底修复时仍保留原 ID，避免导出失真（ADR-065 D6，
   * 对齐 Android `TeamSlot.gameSkillIds`）。
   */
  gameSkillIds?: Array<number | null> | null;
}

/** 队伍槽位 */
export interface TeamSlot {
  /** 稳定标识（槽位生命周期内不变，便于后续拖拽排序） */
  slotId: string;
  pet: TeamSlotPet | null;
  /**
   * 槽位类型（对齐 Android TeamSlot.slotType / Rust team_slots.slot_type）：
   * - 'normal'（缺省）：普通精灵位
   * - 'random'：随机精灵位（大师以下可携带；不绑定具体精灵，每局由游戏随机抽取）
   * 旧数据缺省按 normal 兼容。
   */
  slotType?: 'normal' | 'random';
  /**
   * 随机精灵指定属性（英文枚举名，18 系：normal/grass/fire/water/light/ground/ice/
   * dragon/electric/poison/bug/fighting/flying/cute/ghost/dark/machine/phantom）；
   * slotType='random' 时有效，null/缺省 = 不指定属性（纯随机）。
   * 与阵容码 baseConfId=10000+unit_type 编解码 round-trip（对齐 Kotlin gameUnitTypeToElementName）。
   */
  randomType?: string | null;
}

/** 队伍 */
export interface Team {
  id: string;
  name: string;
  slots: TeamSlot[];
  /** 共鸣魔法 item_id */
  magicId: number | null;
  tags: string[];
  description: string;
  /** 公开/私有阵容（对齐 Flutter Team.isShared；缺省 false = 私有） */
  isShared?: boolean;
  /**
   * 广场分享记录 id（对齐 Flutter Team.sharedLineupId；null/缺省 = 未发布到广场）。
   * 发布成功后由服务端 lineup id 回写；「取消分享」软删后保留（可重新发布）。
   */
  sharedLineupId?: string | null;
  /**
   * ADR-234 AD-3：发布**结果**状态（与 isShared 的「意图」语义分离）。
   * - `none`/缺省：从未尝试发布（或旧数据，按 `sharedLineupId` 推断）
   * - `ok`：服务端已有记录（`sharedLineupId` 非空）
   * - `failed`：最近一次发布尝试失败，原因见 `lastPublishError`
   */
  publishState?: 'none' | 'ok' | 'failed';
  /** ADR-234 AD-3：最近一次发布失败的可读原因（仅 `failed` 时有值；成功后清空） */
  lastPublishError?: string | null;
  /** ADR-234 AD-3：最近一次发布尝试的时刻（毫秒；用于「失败多久了」与重试节流） */
  lastPublishAtMs?: number | null;
  /**
   * ADR-464 S2：队伍剧本（`team_gamescript/v1`，可选；旧数据缺省 = 无剧本区，不迁移）。
   *
   * **存原样 JSON（通道透传保真，CORR-LINEUP-020 同型预防）**：云端/旧数据即使是畸形对象
   * 也原样保留，解析与降级只在渲染层做（`data/teamGamescript.ts::parseTeamGamescript`）——
   * 在存储/同步层重整形或静默丢弃会让下一次上云把别端写入的剧本冲掉。
   * 编辑态写入经 `validateGamescript` 结构级校验（契约 §3 编辑态），队伍保存永不被剧本阻塞。
   */
  gameScript?: TeamGamescriptJson | null;
  updatedAt: number;
}

/**
 * ADR-234 AD-3：队伍的有效发布状态。
 *
 * - `isShared=false` ⇒ `none`（用户已撤回公开意图，历史残留状态一律不显示）；
 * - 有 `sharedLineupId` ⇒ `ok`；
 * - 显式 `failed` ⇒ `failed`（带原因/时间）；
 * - **其余（旧数据 / 云端还原的 purpose=sharing 无 id）⇒ `failed`**：沿用既有「有意图
 *   却没记录」的派生口径，避免升级后红标突然消失、把坏状态藏起来；对账（AD-4）会在
 *   进页面时把它们接回记录或补发，届时自动转 `ok`。
 */
export function publishStateOf(team: Team): 'none' | 'ok' | 'failed' {
  if (!team.isShared) return 'none';
  if (team.sharedLineupId) return 'ok';
  return 'failed';
}

/** 共鸣魔法（对齐 resonance_magics.json） */
export interface ResonanceMagic {
  itemId: number;
  name: string;
  description: string;
  maxUses: number;
  cooldown: number;
  released: boolean;
}

const STORAGE_KEY = 'loy.teams.v1';

// ── 云同步元数据（A6，对齐 Flutter team_sync_provider 的 app_meta 三键） ──

/** 脏队伍 id 集合（增量上传用；对齐 Flutter teams 表 is_dirty） */
const DIRTY_KEY = 'loy.teams.dirty.v1';
/** 已删除队伍 id 列表（增量同步 deletes 用；对齐 Flutter deleted_team_uids） */
const DELETED_UIDS_KEY = 'loy.teams.deleted_uids.v1';
/** 上次云同步时间（ISO 字符串；对齐 Flutter app_meta.last_team_sync_at） */
const LAST_SYNC_AT_KEY = 'loy.teams.last_sync_at.v1';

function readStringList(key: string): string[] {
  try {
    const raw = localStorage.getItem(key);
    const parsed = raw ? JSON.parse(raw) : [];
    return Array.isArray(parsed) ? parsed.filter((x): x is string => typeof x === 'string') : [];
  } catch {
    return [];
  }
}

function writeStringList(key: string, values: string[]): void {
  safeStorage.setItem(key, JSON.stringify(values));
}

/** 标记队伍为脏（保存时调用；增量上传仅上传脏记录） */
export function markTeamDirty(id: string): void {
  const list = readStringList(DIRTY_KEY);
  if (!list.includes(id)) writeStringList(DIRTY_KEY, [...list, id]);
}

/** 读取脏队伍 id 集合 */
export function readDirtyTeamIds(): Set<string> {
  return new Set(readStringList(DIRTY_KEY));
}

/** 记录已删除队伍 id（增量同步 deletes 用） */
export function recordDeletedTeamUid(id: string): void {
  const list = readStringList(DELETED_UIDS_KEY);
  if (!list.includes(id)) writeStringList(DELETED_UIDS_KEY, [...list, id]);
}

/**
 * 批量记录已删除队伍 id（批量删除用；一次读写，去重语义与逐条 `recordDeletedTeamUid` 一致）。
 *
 * 单条路径保留不动（L2-002 优先扩展）：批量删几十条时逐条读写会做 O(n) 次 JSON 序列化，
 * 且中途异常会留下半批 tombstone（云端残留已删队伍）。
 */
export function recordDeletedTeamUids(ids: Iterable<string>): void {
  const incoming = [...ids];
  if (incoming.length === 0) return;
  const list = readStringList(DELETED_UIDS_KEY);
  const merged = [...list];
  for (const id of incoming) if (!merged.includes(id)) merged.push(id);
  if (merged.length !== list.length) writeStringList(DELETED_UIDS_KEY, merged);
}

/** 读取已删除队伍 id 列表 */
export function readDeletedTeamUids(): string[] {
  return readStringList(DELETED_UIDS_KEY);
}

/** 全量同步成功后清零脏标记与删除追踪（对齐 Flutter clearAllTeamDirty + clearDeletedUids） */
export function clearSyncTracking(): void {
  safeStorage.removeItem(DIRTY_KEY);
  safeStorage.removeItem(DELETED_UIDS_KEY);
}

/**
 * 增量同步成功后仅清除**本批**的脏 id 与删除 uid（ADR-089 自动同步）。
 *
 * 不用 clearSyncTracking 的原因：自动同步在飞期间用户可能再保存/删除新队伍
 * （新脏标/新删除 uid 已入列），全清会把未上传的并发变更误标为已同步。
 * 残留判断按值过滤，与 markTeamDirty/recordDeletedTeamUid 的去重语义一致。
 */
export function clearSyncEntries(dirtyIds: string[], deletedUids: string[]): void {
  const dirtySet = new Set(dirtyIds);
  writeStringList(DIRTY_KEY, readStringList(DIRTY_KEY).filter((x) => !dirtySet.has(x)));
  const delSet = new Set(deletedUids);
  writeStringList(DELETED_UIDS_KEY, readStringList(DELETED_UIDS_KEY).filter((x) => !delSet.has(x)));
}

/** 读取上次云同步时间（null = 从未同步） */
export function readLastSyncAt(): string | null {
  return safeStorage.getItem(LAST_SYNC_AT_KEY);
}

/** 写入上次云同步时间 */
export function writeLastSyncAt(iso: string): void {
  safeStorage.setItem(LAST_SYNC_AT_KEY, iso);
}

// ── 队伍编辑草稿（A7，对齐 Flutter TeamDraft：新建未保存直接返回时持久化） ──

const DRAFT_KEY = 'loy.team_draft.v1';

/** 队伍草稿（新建队伍未保存的编辑状态；slots 复用 TeamSlot 全量序列化） */
export interface TeamDraft {
  teamName: string;
  tags: string[];
  magicId: number | null;
  isSharedMode: boolean;
  description: string;
  slots: TeamSlot[];
  savedAt: number;
}

/** 草稿是否有实际内容（至少一个槽位有精灵/随机位；对齐 Flutter TeamDraft.hasContent） */
export function teamDraftHasContent(draft: TeamDraft | null): boolean {
  return !!draft && draft.slots.some((s) => s.pet || s.slotType === 'random');
}

/** 读取队伍草稿（无草稿/空草稿/解析失败 → null） */
export function loadTeamDraft(): TeamDraft | null {
  try {
    const raw = localStorage.getItem(DRAFT_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as TeamDraft;
    if (!parsed || !Array.isArray(parsed.slots)) return null;
    if (!teamDraftHasContent(parsed)) return null;
    // 技能 id 收敛协议 id（与 loadTeams 同口径；旧草稿可能仍存 7999xxx）。
    const slots = parsed.slots.map((slot) => {
      if (!slot.pet) return slot;
      return {
        ...slot,
        pet: {
          ...slot.pet,
          skills: slot.pet.skills.map((id) => canonicalSkillGameId(id)),
          gameSkillIds: migrateSkillIdList(slot.pet.gameSkillIds),
        },
      };
    });
    return { ...parsed, slots };
  } catch {
    return null;
  }
}

/** 保存队伍草稿（无内容时清除已有草稿，对齐 Flutter TeamDraftNotifier.save） */
export function saveTeamDraft(draft: TeamDraft): void {
  if (!teamDraftHasContent(draft)) {
    clearTeamDraft();
    return;
  }
  safeStorage.setItem(DRAFT_KEY, JSON.stringify({ ...draft, savedAt: Date.now() }));
}

/** 清除队伍草稿 */
export function clearTeamDraft(): void {
  safeStorage.removeItem(DRAFT_KEY);
}

// ── 已保存阵容的「编辑草稿」（2026-09-14 新增，用户第七轮拍板：两页都补编辑草稿 + 编辑过程持续自动落盘） ──
//
// 用途：编辑已有阵容时点「传动」跳去传动模拟页，返回后还原未保存的编辑内容（不丢已编辑内容）。
// 与上面的 TeamDraft（新建未保存草稿，由阵容列表页「继续上次的编辑」入口消费）**分键存放**：
// 两者入口语义完全不同——新建入口只应看到「新建未保存」的草稿，若共用一个 key，
// 编辑已有阵容的中间态会被误判为「上次未完成的新建」灌进新建流程。
//
// 还原时机：仅传动模拟页「返回{页面名}」按钮回跳时（该按钮 navigate(from, { state: { restoreDraft: true } })），
// 编辑页据此标记 + teamId 归属双重校验后才还原；用户从列表正常进入编辑页一律读已保存版本。

const EDIT_DRAFT_KEY = 'loy.team_edit_draft.v1';

/** 已保存阵容的编辑草稿（整队序列化，对齐新建草稿的 savedAt/内容判定语义） */
export interface TeamEditDraft {
  /** 归属队伍 id（还原前必须与当前编辑目标一致，防张冠李戴） */
  teamId: string;
  /** 编辑中的整队快照（含 id/sharedLineupId，还原即 setTeam） */
  team: Team;
  /** 公开/私有模式（编辑页独立 state，未存进 team.isShared，需一并还原） */
  isSharedMode: boolean;
  savedAt: number;
}

/** 读取编辑草稿（无草稿 / 解析失败 / 结构不合法 → null） */
export function loadTeamEditDraft(): TeamEditDraft | null {
  try {
    const raw = localStorage.getItem(EDIT_DRAFT_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as TeamEditDraft;
    if (!parsed || typeof parsed.teamId !== 'string' || !parsed.team || !Array.isArray(parsed.team.slots)) return null;
    // 技能 id 收敛协议 id（与 loadTeams 同口径；旧编辑草稿可能仍存 7999xxx）。
    return { ...parsed, team: migrateTeamSkillIds(parsed.team) };
  } catch {
    return null;
  }
}

/** 保存编辑草稿（编辑过程持续自动落盘；保存成功时由调用方 clearTeamEditDraft 清除） */
export function saveTeamEditDraft(draft: TeamEditDraft): void {
  safeStorage.setItem(EDIT_DRAFT_KEY, JSON.stringify({ ...draft, savedAt: Date.now() }));
}

/** 清除编辑草稿 */
export function clearTeamEditDraft(): void {
  safeStorage.removeItem(EDIT_DRAFT_KEY);
}

// ── 阵容扫描结果交接（T6，对齐 Flutter TeamEditPage.initialScanResult） ──

const SCAN_HANDOFF_KEY = 'loy.team_scan_handoff.v1';

/** 扫描导入结果（LineupScanPage 写入，TeamEditPage 消费一次后清除） */
export interface TeamScanHandoff {
  name: string;
  slots: TeamSlot[];
  magicId: number | null;
  /**
   * 完整解析结果（2026-10-27）：扫码导入据此复现**与粘贴导入同一条修正闭环**
   * ——警告明细 / 缺失补选 / 错配询问 / 撤销自动票只在 `applyImportPreview` 内发布，
   * 只交接 slots 会让自愈算完即丢。带该字段时消费方以它重建槽位，`slots` 仅供
   * 无该字段的旧交接兜底（临时阵容交接、桌面助手首发识别出口仍只给 slots）。
   */
  importResult?: LineupImportResult;
  /**
   * 识别原图缩略 dataURL（2026-10-27）：随交接进编辑页，修正向导内展示原图供逐条核对。
   * 扫码页已压到 ≤900px / JPEG 0.75（约 100–250KB），可控在 sessionStorage 配额内。
   */
  sourceImage?: string;
}

/** 写入扫描交接（sessionStorage：仅本页跳转消费，不跨会话） */
export function saveScanHandoff(handoff: TeamScanHandoff): void {
  sessionStorage.setItem(SCAN_HANDOFF_KEY, JSON.stringify(handoff));
}

/** 消费扫描交接（读取后立即清除；无 → null） */
export function consumeScanHandoff(): TeamScanHandoff | null {
  try {
    const raw = sessionStorage.getItem(SCAN_HANDOFF_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as TeamScanHandoff;
    if (!parsed || !Array.isArray(parsed.slots)) return null;
    return parsed;
  } catch {
    return null;
  } finally {
    sessionStorage.removeItem(SCAN_HANDOFF_KEY);
  }
}

/**
 * 加载全部队伍（本地存储）。
 *
 * slots 读边界容错（2026-09-16）：`Team.slots` 类型上声明为非空数组，但镜像/文件是跨启动持久化的
 * 外部数据，历史版本、手工改写、同步冲突都可能产出 `slots: null` 的畸形队伍（实测
 * `localStorage['loy.teams.v1']` 中「W57 N1 畸形队」即 slots 为 null）。裸 `team.slots.filter(...)`
 * 会让消费页挂载即抛 TypeError（BattleAssistantPage 曾整体渲染崩溃 → ErrorBoundary 兜底）。
 * 此处统一把缺失/非法 slots 归一化为空数组（等价「6 个空槽位」的语义），消费方无需各自兜底；
 * 注意：只归一化返回值，不回写存储，镜像中的畸形原文保留到下一次 saveTeam/persistTeams。
 */
export function loadTeams(): Team[] {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed
      .filter((t): t is Team => !!t && typeof t === 'object')
      .map((t) => migrateTeamSkillIds({ ...t, slots: Array.isArray(t.slots) ? t.slots : [] }));
  } catch {
    return [];
  }
}

/**
 * 2026-12-03（DBT-DATA-086 / issue #50）：队伍技能 id 单向收敛（旧 7999xxx → 协议 id）。
 *
 * - `skills` 用**按槽位保序**的 map（不去重！0 = 空槽哨兵，长度/位置必须保持 4 槽语义）；
 * - `gameSkillIds` 的 `null` = 码内空位，保持 null；其余过 canonicalSkillGameId。
 * - 只读迁移（每次 loadTeams 都归一），不回写存储；下一次 saveTeam 自然落新 id。
 */
function migrateSkillIdList(ids: Array<number | null> | null | undefined): Array<number | null> | null {
  if (!Array.isArray(ids)) return null;
  return ids.map((id) => (id == null ? null : canonicalSkillGameId(id)));
}

/** 队伍技能 id 归一（纯函数；导出供回归测试）。 */
export function migrateTeamSkillIds(team: Team): Team {
  let changed = false;
  const slots = team.slots.map((slot) => {
    const pet = slot.pet;
    if (!pet) return slot;
    const skills = pet.skills.map((id) => canonicalSkillGameId(id));
    const gameSkillIds = migrateSkillIdList(pet.gameSkillIds);
    // 2026-12-03：Android 旧数据 BallType.name=PascalCase（Insulated）→ Web 编辑显示未指定；
    // 读边界统一归一为 canonical key（未知值原样保留，不静默丢）。
    const ballType = normalizeBallTypeKey(pet.ballType);
    const sameSkills = skills.length === pet.skills.length
      && skills.every((v, i) => v === pet.skills[i]);
    const samePreserved = !pet.gameSkillIds || (gameSkillIds != null
      && gameSkillIds.length === pet.gameSkillIds.length
      && gameSkillIds.every((v, i) => v === pet.gameSkillIds![i]));
    const sameBall = (pet.ballType ?? null) === ballType;
    if (sameSkills && samePreserved && sameBall) return slot;
    changed = true;
    return { ...slot, pet: { ...pet, skills, gameSkillIds, ballType } };
  });
  return changed ? { ...team, slots } : team;
}

/** 持久化全部队伍（localStorage 兜底镜像先行；桌面端注入后端时异步跟随 save_teams） */
export function persistTeams(teams: Team[]): void {
  const json = JSON.stringify(teams);
  safeStorage.setItem(STORAGE_KEY, json);
  void teamFileBackend?.saveAll(json);
}

/** 新建空队伍（6 空槽位 + 默认名称） */
export function createTeam(): Team {
  const id = `team_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`;
  return {
    id,
    name: '我的队伍',
    slots: Array.from({ length: 6 }, () => ({
      slotId: `slot_${Math.random().toString(36).slice(2, 9)}`,
      pet: null,
    })),
    magicId: null,
    tags: [],
    description: '',
    updatedAt: Date.now(),
  };
}

/** 按 id 查队伍 */
export function getTeam(teams: Team[], id: string): Team | undefined {
  return teams.find((t) => t.id === id);
}

/** 保存队伍（新增或更新，按 updatedAt 排序返回；写脏标记供增量同步） */
export function saveTeam(teams: Team[], team: Team): Team[] {
  // ADR-186：统一在仓储盖 updatedAt（单点）——跨端合并靠它判「本地是否比云端新」，
  // 调用方漏盖会让本地编辑永远输给云端旧副本。
  const stamped: Team = { ...team, updatedAt: Date.now() };
  const exists = teams.some((t) => t.id === stamped.id);
  const next = exists ? teams.map((t) => (t.id === stamped.id ? stamped : t)) : [...teams, stamped];
  next.sort((a, b) => b.updatedAt - a.updatedAt);
  persistTeams(next);
  markTeamDirty(stamped.id);
  return next;
}

/** 删除队伍（记录删除 uid 供增量同步；脏集合中的残留 id 一并清理） */
export function deleteTeam(teams: Team[], id: string): Team[] {
  const next = teams.filter((t) => t.id !== id);
  persistTeams(next);
  // 桌面端后端已注入时补发 delete_team（Rust 原子读改写；与上面 save_teams 全量快照幂等收敛）
  void teamFileBackend?.deleteById(id);
  recordDeletedTeamUid(id);
  return next;
}

/**
 * 批量删除队伍（阵容列表「批量管理」用）。
 *
 * 与逐条调 `deleteTeam` 的差别（纯性能与原子性，语义完全一致）：
 * - **只 persist 一次**：几十支队伍一次 `saveAll` 快照，而不是 n 次全量 JSON 序列化；
 * - **tombstone 一次写**：`recordDeletedTeamUids` 单次读写（增量同步 `deletes` 照常消费）；
 * - 桌面端 `deleteById` 仍按 id 逐条补发——`enqueueWrite` 已把写入串成单链，
 *   且 Rust 侧是原子读改写，最终与上面 `saveAll` 快照收敛到同一份文件。
 *
 * 调用方负责**先**决定哪些 id 真的该删（例如广场下架失败的已分享队伍须排除在外）。
 */
export function deleteTeams(teams: Team[], ids: Iterable<string>): Team[] {
  const target = new Set(ids);
  if (target.size === 0) return teams;
  const next = teams.filter((t) => !target.has(t.id));
  persistTeams(next);
  for (const id of target) void teamFileBackend?.deleteById(id);
  recordDeletedTeamUids(target);
  return next;
}

// ── 桌面端（Tauri）文件持久化（C1 迁移，ADR-005 §3.4；2026-09-07 仅加法改造）──
//
// 约定：
// - Web 端不注入后端 → 行为完全不变（纯 localStorage）。
// - 桌面壳启动时注入 TeamFileBackend（见 desktop-app/src/lib/tauriTeamPersistence.ts）：
//   localStorage 先同步落盘（兜底镜像），Tauri 命令（save_teams / delete_team）异步跟随（持久真相源）。
// - 读取路径不变（loadTeams 同步读镜像）；启动合并由适配层完成（load_teams 结果播种镜像）。
// - 顺序红线：本迁移必须先于「清理缓存」类功能存在——清理只许清 WebView 缓存，
//   不得触碰 app_data_dir/teams.json（防误删队伍）。

/** 文件持久化后端（桌面端注入；实现方须自行兜底、不向上抛异常） */
export interface TeamFileBackend {
  /** 全量保存（对应 Tauri save_teams，整包写入 app_data_dir/teams.json） */
  saveAll(teamsJson: string): Promise<void>;
  /** 按 id 删除（对应 Tauri delete_team，Rust 侧原子读改写） */
  deleteById(teamId: string): Promise<void>;
}

let teamFileBackend: TeamFileBackend | null = null;

/** 注册文件持久化后端（桌面壳启动时调用；传 null 注销，回退纯 localStorage） */
export function registerTeamFileBackend(backend: TeamFileBackend | null): void {
  teamFileBackend = backend;
}

/** 供适配层读取 localStorage 镜像原始 JSON（启动合并用；无内容返回 null） */
export function readTeamsMirrorJson(): string | null {
  return safeStorage.getItem(STORAGE_KEY);
}

/** 供适配层用合并结果覆写 localStorage 镜像（不回写后端，防启动回环） */
export function writeTeamsMirrorJson(teamsJson: string): void {
  safeStorage.setItem(STORAGE_KEY, teamsJson);
}

/**
 * 启动合并（纯函数，file = Tauri teams.json，mirror = localStorage）：
 * 按 id 并集、同一队伍 file 优先（持久文件为真相源，防 WebView2 清缓存丢队伍），
 * 结果按 updatedAt 降序（与 saveTeam 排序口径一致）。解析失败的输入按空数组兜底。
 */
export function mergeTeamsById(fileJson: string | null, mirrorJson: string | null): string {
  const parse = (raw: string | null): Team[] => {
    try {
      const parsed = raw ? JSON.parse(raw) : [];
      return Array.isArray(parsed) ? parsed.filter((t): t is Team => !!t && typeof t === 'object') : [];
    } catch {
      return [];
    }
  };
  const byId = new Map<string, Team>();
  for (const t of parse(mirrorJson)) if (typeof t.id === 'string') byId.set(t.id, t);
  for (const t of parse(fileJson)) if (typeof t.id === 'string') byId.set(t.id, t);
  const merged = [...byId.values()].sort((a, b) => (b.updatedAt ?? 0) - (a.updatedAt ?? 0));
  return JSON.stringify(merged);
}

/** 30 性格（对齐 Flutter natureOptions：6 属性 × 各 5 种增减组合） */
export const NATURES: string[] = [
  // 魔攻+
  '聪明 魔攻+ 物攻-', '专注 魔攻+ 物防-', '偏执 魔攻+ 魔防-', '冷静 魔攻+ 速度-', '理性 魔攻+ 生命-',
  // 物攻+
  '固执 物攻+ 魔攻-', '大胆 物攻+ 物防-', '调皮 物攻+ 魔防-', '勇敢 物攻+ 速度-', '逞强 物攻+ 生命-',
  // 魔防+
  '警惕 魔防+ 物攻-', '害羞 魔防+ 魔攻-', '温顺 魔防+ 物防-', '慎重 魔防+ 速度-', '焦虑 魔防+ 生命-',
  // 物防+
  '稳重 物防+ 物攻-', '天真 物防+ 魔攻-', '悠闲 物防+ 速度-', '懒散 物防+ 魔防-', '坦率 物防+ 生命-',
  // 速度+
  '胆小 速度+ 物攻-', '开朗 速度+ 魔攻-', '急躁 速度+ 物防-', '莽撞 速度+ 魔防-', '热情 速度+ 生命-',
  // 生命+
  '沉默 生命+ 物攻-', '平和 生命+ 魔攻-', '忧郁 生命+ 物防-', '粗心 生命+ 魔防-', '踏实 生命+ 速度-',
];
