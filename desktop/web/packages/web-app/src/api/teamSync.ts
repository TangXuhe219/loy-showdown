/**
 * 队伍域服务端 API（A6 队伍云同步 + A8 取消分享/删除 + A14 发布，2026-09-06）
 *
 * 对齐 Flutter 契约（team_sync_api_client.dart / social_api_client.dart）与本仓
 * Rust battle-server 实际路由（core/battle-server/src/routes/team_sync.rs / lineups.rs）：
 * - GET  /teams             → { teams: CloudTeam[] }（拉取云端阵容库）
 * - POST /teams/sync        → { synced_at, count }（全量替换）
 * - POST /teams/incremental → { synced_at, upserted, deleted }（增量 upserts + deletes）
 * - POST /social/lineups        发布阵容（CreateLineupRequest，team_snapshot_json 为字符串）
 * - PUT  /social/lineups/{id}   作者编辑（sharedLineupId 存在时）
 * - DELETE /social/lineups/{id} 软删除（A8 取消分享 / 彻底删除共用）
 *
 * SavedTeamSpec 契约要点（对齐 battle-protocol saved_team_spec.rs / saved_pet_build_spec.rs）：
 * - form_id：形态稳定标识。Web 用 computeWebFormUid 同算法哈希（缺 pokedex_no，与
 *   Flutter 端 uid 可能不同；同端 round-trip 稳定）。恢复时优先 game_base_conf_id 反查。
 * - skill_ids：技能**名**列表（服务端纯存储；恢复按名反查）；game_skill_ids 并行携带
 *   游戏 id（Web 数据源齐备，跨端恢复首选）。
 * - nature_name：性格前缀（如「胆小」，对齐 Flutter nature.name 粒度）。
 * - iv_*：个体值**内部值 0~60 直传**（单一真相源 = Flutter/Android 客户端现行行为：
 *   team_adapter.dart `ivHp: ivs.hp` 直传、Android TeamSyncRepository `put("iv_speed", slot.ivSpeed)`
 *   直传，服务端 team_sync.rs 原样透传无值域转换）。2026-09-21 修复：Web 曾误按
 *   「原始值 0~10」契约做 ÷6/×6 换算，导致 Flutter/Android 同步下来的队伍在 Web
 *   下载侧 ×6 成 360（速度线爆表 390+ 的根因）；上传侧同步改为直传。下载侧保留
 *   `v<=10 → ×6` 兼容：Web 旧版本上传过 0~10 口径的历史数据（UI 档位 7/8/9/10），
 *   而现行 UI 产生的内部值最小为 42，两者无歧义。
 * - bloodline：'leader' / 系别属性英文名（'fire'）/ null（Web 内部 'type:fire' 去 前缀）。
 * - 随机精灵位（slotType='random'）：走 SavedTeamSpec 顶层 `random_slots: [{ slot_index,
 *   random_type }]`（2026-10-27 契约扩展，服务端 `team_sync.rs` 原样存 spec、canonical 透传；
 *   Android `buildSavedTeamSpec` / 恢复侧同步支持）。**不进 `pets`**（无绑定精灵）。
 *   2026-11-01 修复：契约与恢复侧早就有，但本文件上传方向的返回体一直漏发该字段 ⇒
 *   上云 spec 恒无随机槽，被下一次 take-remote 合并覆盖回空槽（本地随机阵容「变 +」的根因）。
 *
 * 同步策略（对齐 Flutter TeamSyncNotifier）：客户端为主，服务端镜像；全量覆盖 +
 * 增量（脏记录 + 删除追踪，见 data/teamStore.ts）；恢复 A2 宽松模式（族不同跳过、
 * 版本不同按 game id / 名称反查迁移）。
 *
 * ✅ 符合 L1-002（API 层收口）、L1-005（UI 不直接调 API）
 */
import client from './client';
import { loadPetCatalog, petAvatarUrl, type PetFamily, type PetFormEntry } from '../data/petCatalog';
import { loadSkillCatalog, type SkillEntry } from '../data/skillCatalog';
import { normalizeBallTypeKey } from '../data/petBuildBalls';
import type { TeamGamescriptJson } from '../data/teamGamescript';
import { seedDataSource, type ResonanceMagicData } from '../data/seedDataSource';
import {
  type Team,
  type TeamSlot,
  type TeamSlotPet,
  NATURES,
} from '../data/teamStore';

/** 数据包族标识（与 api/formationTemplates.ts PACK_FAMILY_ID 同源 manifest.json；本文件独立声明避免反向依赖） */
const PACK_FAMILY_ID = 'com.loyshowdown.official';

// ── SavedTeamSpec DTO（对齐 battle-protocol saved_team_spec.rs） ──

/** 单只精灵配置 DTO（对齐 SavedPetBuildEntry） */
export interface SavedPetBuildEntrySpec {
  /** 原槽位下标（0..5）；旧 spec 缺省 → 按 pets 顺序落位。 */
  slot_index?: number;
  form_id: string;
  /** 技能名列表（≤4，恢复按名反查） */
  skill_ids: string[];
  build_name?: string | null;
  nature_name?: string | null;
  bloodline?: string | null;
  /** 咕噜球（BallType canonical key；仅「契约的形状」精灵有值，旧 spec / 未指定缺省）。 */
  ball_type?: string | null;
  iv_hp: number;
  iv_attack: number;
  iv_magic_attack: number;
  iv_defense: number;
  iv_magic_defense: number;
  iv_speed: number;
  game_base_conf_id?: number | null;
  game_skill_ids: Array<number | null>;
  pet_name?: string | null;
  form_name?: string | null;
}

/** 队伍同步 DTO（对齐 SavedTeamSpec） */
export interface SavedTeamSpec {
  team_uid: string;
  team_name: string;
  purpose: 'selfUse' | 'sharing';
  resonance_magic: string | null;
  pets: SavedPetBuildEntrySpec[];
  /** 2026-10-27：随机槽（无具体精灵，只有槽位+指定属性）。 */
  random_slots?: Array<{ slot_index: number; random_type: string | null }>;
  pack_family_id: string;
  pack_version: string;
  team_identity: string;
  /**
   * 客户端最后修改时间（epoch 毫秒；ADR-186 队伍跨端同步的版本令牌）。
   * 服务端原样存进 `team_build_spec_json`，其他端拉取后据此判「谁更新」——
   * 服务端 `updated_at` 只是收到时刻，离线设备晚推送会污染它。
   */
  updated_at_ms?: number;
  /** 队伍标签（ADR-186：跨端保真；旧客户端缺省 = 空）。 */
  tags?: string[];
  /** 队伍描述（同上）。 */
  description?: string;
  /**
   * ADR-464 S2：队伍剧本（`team_gamescript/v1`，可选；null = 无剧本，旧客户端缺省同义）。
   * 服务端**原样存** `team_build_spec_json`（team_sync.rs 零改动透传）；组装单点在
   * `assembleSavedTeamSpec`（恒发，含 null——「无剧本」是显式状态，防「缺省=未实现」误读）。
   */
  game_script?: TeamGamescriptJson | null;
  /** 公开阵容标记（同上；purpose 已含 sharing，但此字段与本地语义一一对应）。 */
  is_shared?: boolean;
  /** 已发布阵容 id（同上；取消分享后保留）。 */
  shared_lineup_id?: string | null;
  /**
   * ADR-234 AD-3：发布结果状态随 spec 上云（跨端一致——否则 A 端发布失败、B 端只能
   * 靠 `is_shared && !shared_lineup_id` 反推，失败原因与时间会丢）。
   * 旧客户端缺省 = 按 `shared_lineup_id` 推断（见 `teamFromSpec`）。
   */
  publish_state?: 'none' | 'ok' | 'failed';
  /** ADR-234 AD-3：最近一次发布失败原因（仅 failed 时非空）。 */
  last_publish_error?: string | null;
  /** ADR-234 AD-3：最近一次发布尝试时刻（epoch ms）。 */
  last_publish_at_ms?: number | null;
}

/** GET /teams 单条记录（对齐 CloudTeam） */
export interface CloudTeam {
  team_uid: string;
  team_name: string;
  purpose: string;
  pack_family_id: string;
  pack_version: string;
  team_identity: string;
  team_build_spec: Partial<SavedTeamSpec> | null;
  updated_at: string;
}

/** POST /teams/sync 响应 */
export interface TeamSyncPushData {
  synced_at: string;
  count: number;
}

/** POST /teams/incremental 响应 */
export interface TeamSyncIncrementalData {
  synced_at: string;
  upserted: number;
  deleted: number;
}

/** 恢复结果（对齐 Flutter RestoreResult，供 UI 提示） */
export interface TeamRestoreResult {
  restored: number;
  /** 版本不匹配但反查成功的跨版本迁移数 */
  migrated: number;
  skipped: number;
  /** 恢复后的队伍（调用方 persistTeams + clearSyncTracking） */
  teams: Team[];
  syncedAt: string;
}

// ── 内部工具 ──

/** Web 端形态稳定标识（与 api/formationTemplates.ts computeWebFormUid 同算法：缺 pokedex_no） */
async function webFormUid(form: {
  petName: string;
  formName: string;
  primaryType: string;
  secondaryType: string | null;
  baseStats: { hp: number; attack: number; magicAttack: number; defense: number; magicDefense: number; speed: number };
}): Promise<string> {
  const s = form.baseStats;
  const input =
    `${form.formName ?? ''}|${form.petName ?? ''}|${form.primaryType ?? ''}|` +
    `${form.secondaryType ?? ''}|${s?.hp ?? 0}|${s?.attack ?? 0}|${s?.magicAttack ?? 0}|` +
    `${s?.defense ?? 0}|${s?.magicDefense ?? 0}|${s?.speed ?? 0}`;
  const data = new TextEncoder().encode(input);
  try {
    const digest = await crypto.subtle.digest('SHA-256', data);
    return Array.from(new Uint8Array(digest)).map((b) => b.toString(16).padStart(2, '0')).join('').slice(0, 16);
  } catch {
    let h = 5381;
    for (let i = 0; i < input.length; i++) h = (h * 33) ^ input.charCodeAt(i);
    return (h >>> 0).toString(16).padStart(8, '0').repeat(2).slice(0, 16);
  }
}

/** 性格完整名 → 前缀（「胆小 速度+ 物攻-」→「胆小」） */
function naturePrefix(nature: string | null | undefined): string {
  return nature ? nature.trim().split(' ')[0] : '';
}

/** 性格前缀 → Web 槽位完整名（反查 NATURES；未命中 → null） */
function natureFullNameFromPrefix(prefix: string): string | null {
  if (!prefix) return null;
  return NATURES.find((n) => n.trim().split(' ')[0] === prefix) ?? null;
}

/** Web 内部血脉（'leader'/'type:fire'/null）→ spec 血脉（'leader'/'fire'/null） */
function bloodlineToSpec(bloodline: string | null | undefined): string | null {
  if (!bloodline) return null;
  if (bloodline === 'leader') return 'leader';
  return bloodline.startsWith('type:') ? bloodline.slice(5) : bloodline;
}

/** spec 血脉 → Web 内部血脉（'fire'→'type:fire'；''→null） */
function bloodlineFromSpec(v: string | null | undefined): string | null {
  if (!v) return null;
  if (v === 'leader') return 'leader';
  return `type:${v}`;
}

/** Web 内部个体值（0~60）→ spec 直传（对齐 Flutter/Android：内部值原样上传，无换算） */
function ivToSpec(v: number | undefined): number {
  return v && v > 0 ? v : 0;
}

/**
 * spec 个体值 → Web 内部值（0~60 直用；`v<=10` 视为 Web 旧版上传的 0~10 历史口径 ×6 还原）。
 * 判别安全性：现行 UI 档位（IvEditor ×6）产生的非零值最小为 42，与 1~10 无交集。
 */
function ivFromSpec(v: number | null | undefined): number | undefined {
  if (!v || v <= 0) return undefined;
  return v <= 10 ? v * 6 : v;
}

/** 当前数据包版本（manifest 缺失 → ''，服务端/恢复侧按空放行） */
async function packVersion(): Promise<string> {
  try {
    const manifest = await seedDataSource.loadManifest();
    return manifest?.pack_version ?? '';
  } catch {
    return '';
  }
}

// ── Team → SavedTeamSpec（上传方向） ──

/**
 * 纯组装：已解析好的槽位产物 → SavedTeamSpec（无 IO，可脱离图鉴种子单测）。
 *
 * 抽出的原因（2026-11-01）：`random_slots` 曾「收集了却没回填返回体」，而该函数依赖
 * 图鉴/技能种子加载、无法在单测里直接跑 ⇒ 漏字段无人发现。组装独立后由
 * `tests/team-saved-spec-random.test.ts` 锁字段（L2-004 纯逻辑可单测）。
 */
export function assembleSavedTeamSpec(params: {
  team: Team;
  pets: SavedPetBuildEntrySpec[];
  petNames: string[];
  packVersion: string;
  resonanceMagic: string | null;
}): SavedTeamSpec {
  const { team, pets, petNames, packVersion: version, resonanceMagic } = params;
  // 随机槽**在本函数内从 team.slots 直接派生**（不接收外部传参）：扫描与回填同一处，
  // 结构上消除「收集了却忘记挂进返回体」这类漏字段（2026-11-01 事故根因）。
  const randomSlots = team.slots.flatMap((slot, slotIndex) =>
    slot.slotType === 'random'
      ? [{ slot_index: slotIndex, random_type: slot.randomType ?? null }]
      : [],
  );
  return {
    team_uid: team.id,
    team_name: team.name,
    purpose: team.isShared ? 'sharing' : 'selfUse',
    resonance_magic: resonanceMagic,
    pets,
    pack_family_id: PACK_FAMILY_ID,
    pack_version: version,
    // 阵容聚合标识（对齐 computeTeamIdentity 口径：精灵名排序拼接，服务端不校验格式）
    team_identity: [...petNames].sort().join('_'),
    // ADR-186：客户端修改时间 + 队伍元数据随 spec 上云（服务端不解析，仅镜像存储）——
    // 旧实现只传 name/purpose/slots ⇒ 跨端同步后标签/描述/分享关联丢失。
    updated_at_ms: team.updatedAt > 0 ? team.updatedAt : Date.now(),
    tags: team.tags ?? [],
    description: team.description ?? '',
    is_shared: team.isShared === true,
    shared_lineup_id: team.sharedLineupId ?? null,
    // ADR-234 AD-3：发布结果状态随 spec 上云（跨端一致，失败原因不丢）
    publish_state: team.sharedLineupId ? 'ok' : team.publishState === 'failed' ? 'failed' : 'none',
    last_publish_error: team.lastPublishError ?? null,
    last_publish_at_ms: team.lastPublishAtMs ?? null,
    // 2026-11-01 修复（P0 数据丢失）：随机槽**必须挂进返回体**。10-27 落地时只加了收集循环
    // 与恢复侧还原，忘了回填本字段 ⇒ 上云 spec 恒无 random_slots，而发布快照
    // （buildTeamSnapshotJson）却有 ⇒「广场看到随机槽、本地/下一次同步只剩固定位」：
    // 上传后脏标被清 → 下一次 syncTeamsNow 判 take-remote → 用无随机槽的云端副本覆盖本地。
    // 恒发数组（含空数组）：清空随机槽同样是有效变更，显式表达比「缺省」更不易被误读。
    random_slots: randomSlots,
    // ADR-464 S2：队伍剧本随 spec 上云（恒发含 null = 无剧本；原样透传不重整形——
    // 通道漏字段 = Android 一次同步冲掉 Web 写入的剧本，CORR-LINEUP-020 同型）。
    game_script: team.gameScript ?? null,
  };
}

/** Web 队伍 → SavedTeamSpec（随机位进顶层 `random_slots`，与发布快照同口径） */
export async function toSavedTeamSpec(team: Team): Promise<SavedTeamSpec> {
  const [catalog, skills, version] = await Promise.all([loadPetCatalog(), loadSkillCatalog(), packVersion()]);
  const skillById = new Map(skills.map((s) => [s.id, s]));
  const familyById = new Map(catalog.map((f) => [f.id, f]));

  const pets: SavedPetBuildEntrySpec[] = [];
  const petNames: string[] = [];
  for (const [slotIndex, slot] of team.slots.entries()) {
    // 随机槽不进 pets（无 pet_name，服务端物化索引会过滤）；顶层 random_slots 由
    // assembleSavedTeamSpec 直接从 team.slots 派生，此处只负责跳过。
    if (slot.slotType === 'random') continue;
    if (!slot.pet) continue;
    const pet = slot.pet;
    const family = familyById.get(pet.familyId);
    const form = family
      ? (pet.formId != null ? family.forms.find((f) => f.formId === pet.formId) : undefined) ?? family.mainForm
      : null;
    petNames.push(pet.name);
    pets.push({
      slot_index: slotIndex,
      form_id: form ? await webFormUid(toFormUidInput(form)) : '',
      skill_ids: pet.skills.map((sid) => skillById.get(sid)?.name ?? '').filter(Boolean).slice(0, 4),
      build_name: null,
      nature_name: naturePrefix(pet.nature) || null,
      bloodline: bloodlineToSpec(pet.bloodline),
      // 咕噜球（2026-12-05 修复）：此前漏传 ⇒ 云端 spec 无球种，下一次 take-remote
      // 用云端副本覆盖本地，编辑器里设置的球种恒丢失。键统一走 normalizeBallTypeKey。
      ball_type: normalizeBallTypeKey(pet.ballType),
      iv_hp: ivToSpec(pet.ivs?.hp),
      iv_attack: ivToSpec(pet.ivs?.attack),
      iv_magic_attack: ivToSpec(pet.ivs?.magicAttack),
      iv_defense: ivToSpec(pet.ivs?.defense),
      iv_magic_defense: ivToSpec(pet.ivs?.magicDefense),
      iv_speed: ivToSpec(pet.ivs?.speed),
      // ADR-065 D6：优先发送导入时保留的原游戏 ID（与技能同序紧凑列表），缺省回退图鉴反查值
      game_base_conf_id: pet.gameBaseConfId ?? form?.gameBaseConfId ?? null,
      game_skill_ids: padToFour(
        pet.gameSkillIds ?? pet.skills.slice(0, 4).map((sid) => skillById.get(sid)?.gameSkillId ?? null),
      ),
      pet_name: pet.name,
      form_name: form?.formName || null,
    });
  }

  return assembleSavedTeamSpec({
    team,
    pets,
    petNames,
    packVersion: version,
    resonanceMagic: team.magicId != null ? await magicNameById(team.magicId) : null,
  });
}

function toFormUidInput(form: PetFormEntry) {
  return {
    petName: form.petName,
    formName: form.formName,
    primaryType: form.primaryType,
    secondaryType: form.secondaryType ?? null,
    baseStats: form.baseStats,
  };
}

/** 队伍全部普通精灵位的 Web form uid（按槽位顺序；随机位/空位跳过。A11 模板上传消费） */
export async function slotWebFormUids(team: Team): Promise<string[]> {
  const catalog = await loadPetCatalog();
  const familyById = new Map(catalog.map((f) => [f.id, f]));
  const uids: string[] = [];
  for (const slot of team.slots) {
    const pet = slot.pet;
    if (!pet) continue;
    const family = familyById.get(pet.familyId);
    const form = family
      ? (pet.formId != null ? family.forms.find((f) => f.formId === pet.formId) : undefined) ?? family.mainForm
      : null;
    if (form) uids.push(await webFormUid(toFormUidInput(form)));
  }
  return uids;
}

/** 共鸣魔法 item_id → 展示名（resonance_magics.json；未命中 → null） */
async function magicNameById(itemId: number): Promise<string | null> {
  const magics = await loadMagics();
  return magics.find((m) => m.item_id === itemId)?.name ?? null;
}

/** 共鸣魔法展示名 → item_id（恢复方向反查） */
async function magicIdByName(name: string): Promise<number | null> {
  const magics = await loadMagics();
  return magics.find((m) => m.name === name)?.item_id ?? null;
}

let magicsCache: ResonanceMagicData[] | null = null;
async function loadMagics(): Promise<ResonanceMagicData[]> {
  if (!magicsCache) {
    try {
      const res = await seedDataSource.loadResonanceMagics();
      magicsCache = (res.resonance_magics ?? []) as ResonanceMagicData[];
    } catch {
      magicsCache = [];
    }
  }
  return magicsCache;
}

// ── SavedTeamSpec → Team（恢复方向，A2 宽松模式） ──

/** 云端 spec → 本地队伍（版本宽松模式；返回 null 表示该队伍反查失败计为跳过） */
async function teamFromSpec(
  cloud: CloudTeam,
  spec: Partial<SavedTeamSpec>,
  ctx: RestoreContext,
  versionExact: boolean,
): Promise<{ team: Team; migrated: boolean } | null> {
  const slots: TeamSlot[] = Array.from({ length: 6 }, (_, i) => ({
    slotId: `slot_${cloud.team_uid}_${i}`,
    pet: null,
  }));
  let fill = 0;
  let placed = 0;
  for (const [seq, entry] of (spec.pets ?? []).entries()) {
    if (fill >= 6) break;
    const resolved = resolvePetEntry(entry, ctx);
    if (!resolved) return null; // 对齐 Flutter：任一精灵还原失败 → 整支队伍失败
    const idx = Math.min(5, Math.max(0, entry.slot_index ?? seq));
    const target = slots[idx].pet ? slots.findIndex((s) => !s.pet) : idx;
    if (target < 0) break;
    slots[target] = { slotId: slots[target].slotId, pet: resolved, slotType: 'normal', randomType: null };
    fill++;
    placed++;
  }
  // 2026-10-27：随机槽放回原下标（旧 spec 无 random_slots → 保持空槽）。
  for (const rs of spec.random_slots ?? []) {
    const idx = Math.min(5, Math.max(0, rs.slot_index));
    if (!slots[idx].pet) {
      slots[idx] = { slotId: slots[idx].slotId, pet: null, slotType: 'random', randomType: rs.random_type ?? null };
    }
  }
  if (placed === 0) return null;

  const magicId = spec.resonance_magic ? await magicIdByName(spec.resonance_magic) : null;
  const sharedLineupId = typeof spec.shared_lineup_id === 'string' ? spec.shared_lineup_id : null;
  const isShared = spec.is_shared === true || (cloud.purpose || spec.purpose) === 'sharing';
  const team: Team = {
    // 云端 team_uid 直接作为本地 id（后续增量删除/更新按同一 uid 闭环）
    id: cloud.team_uid || spec.team_uid || `team_${Date.now()}`,
    name: cloud.team_name || spec.team_name || '',
    slots,
    magicId,
    // ADR-186：元数据从 spec 还原（旧客户端无字段 ⇒ 空/按 purpose 推）
    tags: Array.isArray(spec.tags) ? spec.tags.filter((x): x is string => typeof x === 'string') : [],
    description: typeof spec.description === 'string' ? spec.description : '',
    isShared,
    sharedLineupId,
    // ADR-234 AD-3：发布状态（旧 spec 无字段 ⇒ 按已分享+id 推断；失败的旧数据无从得知原因）
    publishState: !isShared ? 'none' : sharedLineupId ? 'ok' : spec.publish_state === 'failed' ? 'failed' : 'none',
    lastPublishError:
      typeof spec.last_publish_error === 'string' && spec.last_publish_error ? spec.last_publish_error : null,
    lastPublishAtMs: typeof spec.last_publish_at_ms === 'number' ? spec.last_publish_at_ms : null,
    // ADR-464 S2：剧本原样透传回本地（含畸形对象也保留——渲染层降级，存储层不丢；
    // 非对象 = 云端坏数据/旧客户端，落 null，防止把垃圾带进本地 Team 类型）。
    gameScript:
      typeof spec.game_script === 'object' && spec.game_script !== null
        ? (spec.game_script as TeamGamescriptJson)
        : null,
    updatedAt: Date.parse(cloud.updated_at) || Date.now(),
  };
  return { team, migrated: !versionExact };
}

/** 恢复上下文（预建反查索引，避免 N+1） */
interface RestoreContext {
  skillByName: Map<string, SkillEntry>;
  familyById: Map<number, PetFamily>;
  /** game_base_conf_id → (family, form)，default 形态优先 */
  formByBaseConfId: Map<number, { family: PetFamily; form: PetFormEntry }>;
  /** Web form uid → (family, form) */
  formByWebUid: Map<string, { family: PetFamily; form: PetFormEntry }>;
  /** "精灵名|形态名" → (family, form) */
  formByPetAndFormName: Map<string, { family: PetFamily; form: PetFormEntry }>;
  /** 精灵名 → 候选形态列表（首个 default 优先） */
  formsByPetName: Map<string, Array<{ family: PetFamily; form: PetFormEntry }>>;
}

async function buildRestoreContext(): Promise<RestoreContext> {
  const [catalog, skills] = await Promise.all([loadPetCatalog(), loadSkillCatalog()]);
  const ctx: RestoreContext = {
    skillByName: new Map(skills.map((s) => [s.name, s])),
    familyById: new Map(catalog.map((f) => [f.id, f])),
    formByBaseConfId: new Map(),
    formByWebUid: new Map(),
    formByPetAndFormName: new Map(),
    formsByPetName: new Map(),
  };
  for (const family of catalog) {
    for (const form of family.forms) {
      const entry = { family, form };
      if (form.gameBaseConfId != null) {
        const existing = ctx.formByBaseConfId.get(form.gameBaseConfId);
        if (!existing || (form.formType === 'default' && existing.form.formType !== 'default')) {
          ctx.formByBaseConfId.set(form.gameBaseConfId, entry);
        }
      }
      ctx.formByWebUid.set(await webFormUid(toFormUidInput(form)), entry);
      const nameKey = `${form.petName}|${form.formName || ''}`;
      ctx.formByPetAndFormName.set(nameKey, entry);
      const list = ctx.formsByPetName.get(form.petName) ?? [];
      list.push(entry);
      ctx.formsByPetName.set(form.petName, list);
    }
  }
  return ctx;
}

/** 单只精灵 DTO → Web 槽位配置（game id 精确 → form uid → 名称兜底；全失败 → null） */
function resolvePetEntry(entry: SavedPetBuildEntrySpec, ctx: RestoreContext): TeamSlotPet | null {
  let hit: { family: PetFamily; form: PetFormEntry } | undefined;
  if (entry.game_base_conf_id != null) hit = ctx.formByBaseConfId.get(entry.game_base_conf_id);
  if (!hit && entry.form_id) hit = ctx.formByWebUid.get(entry.form_id);
  if (!hit && entry.pet_name) {
    const exact = entry.form_name ? ctx.formByPetAndFormName.get(`${entry.pet_name}|${entry.form_name}`) : undefined;
    if (exact) {
      hit = exact;
    } else {
      const candidates = ctx.formsByPetName.get(entry.pet_name) ?? [];
      hit = candidates.find((c) => !c.form.formName) ?? candidates[0];
    }
  }
  if (!hit) return null;

  const skills = entry.skill_ids
    .map((name) => ctx.skillByName.get(name)?.id)
    .filter((id): id is number => id != null)
    .slice(0, 4);
  // ADR-065 D6：回填原游戏 ID（与 skills 同序紧凑列表；仅保留非空项）
  const gameSkillIds = entry.skill_ids
    .map((name, i) => (name && ctx.skillByName.has(name) ? entry.game_skill_ids?.[i] ?? null : null))
    .filter((gid): gid is number => gid != null)
    .slice(0, 4);

  return {
    familyId: hit.family.id,
    name: hit.form.petName,
    iconUrl: petAvatarUrl(hit.family.name, hit.form),
    formId: hit.form.formId,
    nature: natureFullNameFromPrefix(entry.nature_name ?? ''),
    ivs: {
      hp: ivFromSpec(entry.iv_hp),
      attack: ivFromSpec(entry.iv_attack),
      magicAttack: ivFromSpec(entry.iv_magic_attack),
      defense: ivFromSpec(entry.iv_defense),
      magicDefense: ivFromSpec(entry.iv_magic_defense),
      speed: ivFromSpec(entry.iv_speed),
    },
    bloodline: bloodlineFromSpec(entry.bloodline),
    // 咕噜球（2026-12-05 修复）：spec 有值则回填；旧 spec 缺省 = 未指定。
    ballType: normalizeBallTypeKey(entry.ball_type),
    skills,
    gameBaseConfId: entry.game_base_conf_id ?? null,
    gameSkillIds: gameSkillIds.length > 0 ? gameSkillIds : null,
  };
}

/** 原游戏技能 ID 列表 → 定长 4 槽（缺位补 null，对齐服务端 `game_skill_ids` 契约） */
function padToFour(ids: Array<number | null>): Array<number | null> {
  const out = ids.slice(0, 4);
  while (out.length < 4) out.push(null);
  return out;
}

/** 数据包族兼容（对齐 Flutter _isPackFamilyCompatible：任一为空放行） */
function isPackFamilyCompatible(cloudFamily: string, localFamily: string): boolean {
  if (!localFamily) return true;
  if (!cloudFamily) return true;
  return cloudFamily === localFamily;
}

// ── HTTP（错误语义：抛错由 UI 捕获 toast，对齐 api/ 客户端拦截器 401 自动刷新） ──

/** GET /teams — 拉取当前账号云端阵容 */
export async function fetchCloudTeams(): Promise<CloudTeam[]> {
  const { data } = await client.get<{ teams: CloudTeam[] }>('/teams');
  return Array.isArray(data?.teams) ? data.teams : [];
}

/** POST /teams/sync — 全量上传覆盖服务端 */
export async function syncAllTeams(teams: Team[]): Promise<TeamSyncPushData> {
  const specs = await Promise.all(teams.map((t) => toSavedTeamSpec(t)));
  const { data } = await client.post<TeamSyncPushData>('/teams/sync', {
    teams: specs,
  });
  return { synced_at: data.synced_at ?? '', count: data.count ?? specs.length };
}

/** POST /teams/incremental — 增量上传（脏记录 + 已删除 uid） */
export async function incrementalSyncTeams(
  upserts: Team[],
  deletes: string[],
): Promise<TeamSyncIncrementalData> {
  const specs = await Promise.all(upserts.map((t) => toSavedTeamSpec(t)));
  const { data } = await client.post<TeamSyncIncrementalData>('/teams/incremental', {
    upserts: specs,
    deletes,
  });
  return { synced_at: data.synced_at ?? '', upserted: data.upserted ?? 0, deleted: data.deleted ?? 0 };
}

/**
 * 从云端恢复阵容（GET /teams → 宽松反查 → Team 列表）。
 * 不落库：调用方 persistTeams(restored.teams) + clearSyncTracking() + writeLastSyncAt()。
 */
export async function restoreTeamsFromCloud(
  /** 已拉取的云端列表（自动同步复用同一次 GET，避免二次请求）；缺省自行拉取。 */
  preloaded?: CloudTeam[],
): Promise<TeamRestoreResult> {
  const [cloudTeams, localVersion] = await Promise.all([
    preloaded ? Promise.resolve(preloaded) : fetchCloudTeams(),
    packVersion(),
  ]);
  const ctx = await buildRestoreContext();
  const teams: Team[] = [];
  let migrated = 0;
  let skipped = 0;
  let syncedAt = '';
  for (const cloud of cloudTeams) {
    syncedAt = cloud.updated_at || syncedAt;
    const spec = cloud.team_build_spec;
    if (!spec) {
      skipped++;
      continue;
    }
    if (!isPackFamilyCompatible(cloud.pack_family_id, PACK_FAMILY_ID)) {
      skipped++;
      continue;
    }
    const versionExact = !localVersion || !cloud.pack_version || cloud.pack_version === localVersion;
    const restored = await teamFromSpec(cloud, spec, ctx, versionExact);
    if (!restored) {
      skipped++;
      continue;
    }
    teams.push(restored.team);
    if (restored.migrated) migrated++;
  }
  return {
    restored: teams.length,
    migrated,
    skipped,
    teams,
    syncedAt: syncedAt || new Date().toISOString(),
  };
}

// ── A11：Team → FormationTemplateSpec 上传（全局模板库，尽力而为） ──
//
// 对齐 Flutter formation_template_provider.uploadTeamTemplate：
// - POST /formation-templates（登录；服务端 create_formation_template）
// - formation_template_uid：阵容内容哈希（SHA-256 前 16 位），字段口径与 Flutter
//   computeFormationTemplateUid 一致（formUid|技能|性格|ivs|血脉|球种，精灵串排序后
//   入哈希，末尾追加共鸣魔法名）。Web 的 formUid/skillUid 与 Flutter 端不同源
//   （缺 pokedex_no/skillUid），跨端 uid 不一致属已知数据源差距；同端 round-trip 稳定。
// - team_snapshot：SavedTeamSpec 对象（toSavedTeamSpec 直传，与云同步同一份序列化）。
//   Flutter 上传前 IV 归一化保证「模板 uid == 发布阵容 uid」；Web 端模板与发布走
//   同一份 spec/uid 计算，口径天然一致。
// - strategic_profile：Web 端无 StrategicProfileGenerator，省略（服务端可空，落 '{}'）。
//
// 注：本函数按边界放于本文件（formationTemplates.ts 存量内容触发 Mimosa 误报拦截，
// 本会话不可写）；与 matchFormation（formationTemplates.ts）分属同域读写两侧。

/**
 * 计算阵容模板 UID（Web 版 computeFormationTemplateUid，16 位十六进制）。
 * 顺序无关：精灵串排序后入哈希，槽位顺序不影响 uid；精确到配置（性格/ivs/血脉/技能/球种）。
 */
export async function computeWebFormationTemplateUid(team: Team): Promise<string> {
  const catalog = await loadPetCatalog();
  const familyById = new Map(catalog.map((f) => [f.id, f]));

  const buildSpecs: string[] = [];
  for (const slot of team.slots) {
    const pet = slot.pet;
    if (!pet) continue;
    const family = familyById.get(pet.familyId);
    const form = family
      ? (pet.formId != null ? family.forms.find((f) => f.formId === pet.formId) : undefined) ?? family.mainForm
      : null;
    const formUid = form ? await webFormUid(toFormUidInput(form)) : '';
    const skillUids = pet.skills.map((sid) => String(sid)).sort();
    const ivsStr = [
      ivToSpec(pet.ivs?.hp),
      ivToSpec(pet.ivs?.attack),
      ivToSpec(pet.ivs?.magicAttack),
      ivToSpec(pet.ivs?.defense),
      ivToSpec(pet.ivs?.magicDefense),
      ivToSpec(pet.ivs?.speed),
    ].join('_');
    let bloodlineStr = 'none';
    if (pet.bloodline === 'leader') bloodlineStr = 'LeaderBloodline';
    else if (pet.bloodline) bloodlineStr = `TypeBloodline:${bloodlineToSpec(pet.bloodline)}`;
    buildSpecs.push([formUid, ...skillUids, naturePrefix(pet.nature), ivsStr, bloodlineStr, normalizeBallTypeKey(pet.ballType) ?? 'none'].join('|'));
  }
  buildSpecs.sort();
  const magicName = team.magicId != null ? ((await magicNameById(team.magicId)) ?? '') : '';
  const input = buildSpecs.join('|') + '|' + magicName;
  const data = new TextEncoder().encode(input);
  try {
    const digest = await crypto.subtle.digest('SHA-256', data);
    return Array.from(new Uint8Array(digest)).map((b) => b.toString(16).padStart(2, '0')).join('').slice(0, 16);
  } catch {
    let h = 5381;
    for (let i = 0; i < input.length; i++) h = (h * 33) ^ input.charCodeAt(i);
    return (h >>> 0).toString(16).padStart(8, '0').repeat(2).slice(0, 16);
  }
}

/**
 * 上传单支阵容模板到全局模板库（登录；失败返回 false 不抛错）。
 * 队伍无普通精灵位时跳过（对齐 Flutter：members.isEmpty 不上传，模板库只收录有成员的阵容）。
 */
export async function uploadTeamTemplate(team: Team): Promise<boolean> {
  if (!team.slots.some((s) => s.pet)) return false;
  try {
    const spec = await toSavedTeamSpec(team);
    const formUids = (await slotWebFormUids(team)).sort();
    if (formUids.length === 0) return false;
    const uid = await computeWebFormationTemplateUid(team);
    const res = await client.post<{ formation_template_uid: string }>('/formation-templates', {
      formation_template_uid: uid,
      form_uids: formUids,
      team_snapshot: spec,
      pack_family_id: PACK_FAMILY_ID,
      pack_version: await packVersion(),
    });
    return Boolean(res.data?.formation_template_uid);
  } catch {
    // 尽力而为：鉴权/网络失败静默跳过，不登出、不阻塞同步主流程
    return false;
  }
}

/** 批量上传阵容模板（A11 保存钩子：队伍云同步成功后调用；返回成功数） */
export async function uploadTeamTemplatesBestEffort(teams: Team[]): Promise<number> {
  let ok = 0;
  for (const team of teams) {
    if (await uploadTeamTemplate(team)) ok++;
  }
  return ok;
}

// ── A8 / A14：阵容发布域（POST/PUT/DELETE /social/lineups；api/social.ts 本批只读冻结） ──

/** 发布阵容请求（对齐 Rust CreateLineupRequest；team_snapshot_json 为 JSON 字符串） */
export interface PublishLineupParams {
  title: string;
  description?: string | null;
  /** 快照 JSON 字符串：{ members: [{ pet_name, pet_form_uid, form_name?, nature, bloodline, skills }] }（form_name 仅变体/首领形态携带） */
  teamSnapshotJson: string;
  resonanceMagicName?: string | null;
  tags: string[];
  /**
   * ADR-234 AD-1/AD-2：发布者本地队伍 id（幂等键 + 自愈对账键）。
   * 服务端以 `(账号, 本字段)` 判重复发布 ⇒ 重试恒安全（不再造重复广场记录）；
   * `/social/lineups/mine` 原样回传，客户端据此回填 `sharedLineupId`。
   */
  sourceTeamLocalId?: string | null;
  /**
   * ADR-402：发布时预存的配队分析快照（`lineup-analysis/v1` 原始 JSON 字符串）。
   * 广场详情直接读它渲染 5 张检查卡，不再每次打开都跑一遍引擎（队友/访客视角零计算）。
   * 缺省 = 不上传（旧客户端 / 引擎不可用），读面回退本地计算。
   */
  analysisJson?: string | null;
}

/** 发布阵容响应（SharedLineup + coin_reward 顶层嵌入） */
export interface PublishLineupResult {
  id: string;
  coin_reward?: { awarded: number; balance: number };
}

/**
 * Web 队伍 → 广场快照 JSON 字符串。
 * members 仅含普通精灵位（随机位无 pet_name，服务端物化索引会过滤；Flutter 快照同构无随机位）。
 */
export async function buildTeamSnapshotJson(team: Team): Promise<string> {
  const [catalog, skills] = await Promise.all([loadPetCatalog(), loadSkillCatalog()]);
  const skillById = new Map(skills.map((s) => [s.id, s]));
  const familyById = new Map(catalog.map((f) => [f.id, f]));
  const members = [];
  const randomSlots: Array<{ slot_index: number; random_type: string | null }> = [];
  for (const [slotIndex, slot] of team.slots.entries()) {
    if (slot.slotType === 'random') {
      randomSlots.push({ slot_index: slotIndex, random_type: slot.randomType ?? null });
      continue;
    }
    if (!slot.pet) continue;
    const pet = slot.pet;
    const family = familyById.get(pet.familyId);
    const form = family
      ? (pet.formId != null ? family.forms.find((f) => f.formId === pet.formId) : undefined) ?? family.mainForm
      : null;
    members.push({
      slot_index: slotIndex,
      pet_name: pet.name,
      pet_form_uid: form ? await webFormUid(toFormUidInput(form)) : '',
      // form_name 仅变体/首领形态有值，默认形态省略键（对齐 Flutter _buildTeamSnapshot：不写空串）
      ...(form?.formName ? { form_name: form.formName } : {}),
      // 性格写全量串（含「魔攻+ 物攻-」修正说明，对齐 Android 写侧 nature_name 契约）——
      // 此前只写前缀导致广场面板无法展示加减明细（2026-10-27 用户反馈；DBT-DATA-056 性格项收敛）。
      // 阵容码 spec（toSavedTeamSpec/buildSpecs）仍用前缀，那是游戏码格式，勿改。
      nature: pet.nature?.trim() || null,
      bloodline: bloodlineToSpec(pet.bloodline),
      // 咕噜球随发布快照上云（广场详情已读 member.ball_type；此前 Web 发布恒缺该字段）。
      ball_type: normalizeBallTypeKey(pet.ballType),
      skills: pet.skills.map((sid) => skillById.get(sid)?.name ?? '').filter(Boolean).slice(0, 4),
      iv: {
        hp: ivToSpec(pet.ivs?.hp),
        attack: ivToSpec(pet.ivs?.attack),
        magic_attack: ivToSpec(pet.ivs?.magicAttack),
        defense: ivToSpec(pet.ivs?.defense),
        magic_defense: ivToSpec(pet.ivs?.magicDefense),
        speed: ivToSpec(pet.ivs?.speed),
      },
    });
  }
  // ADR-464 S2：队伍剧本随发布快照上云（服务端 TEXT 原样透传零改动；广场详情读侧按
  // 契约 §3 读取态降级渲染）。原样携带 team.gameScript，不做任何重整形。
  const gameScriptKey = team.gameScript ? { game_script: team.gameScript } : {};
  return JSON.stringify({
    members,
    ...gameScriptKey,
    ...(randomSlots.length > 0 ? { random_slots: randomSlots } : {}),
  });
}

/** POST /social/lineups — 发布阵容到广场（需登录；成功返回 lineup id + 洛奕币奖励） */
export async function publishLineup(params: PublishLineupParams): Promise<PublishLineupResult> {
  const { data } = await client.post<PublishLineupResult>('/social/lineups', {
    title: params.title,
    ...(params.description ? { description: params.description } : {}),
    team_snapshot_json: params.teamSnapshotJson,
    ...(params.resonanceMagicName ? { resonance_magic_name: params.resonanceMagicName } : {}),
    tags: params.tags,
    // ADR-234 AD-2：恒发幂等键（服务端按账号+本字段判重；缺省服务端按旧语义纯插入）
    ...(params.sourceTeamLocalId ? { source_team_local_id: params.sourceTeamLocalId } : {}),
    // ADR-402：分析快照（服务端两道闸：JSON 对象 + ≤512KB）
    ...(params.analysisJson ? { analysis_json: params.analysisJson } : {}),
  });
  return data;
}

/** PUT /social/lineups/{id} — 作者编辑已发布阵容（version+1） */
export async function updatePublishedLineup(
  lineupId: string,
  params: PublishLineupParams,
): Promise<void> {
  await client.put(`/social/lineups/${encodeURIComponent(lineupId)}`, {
    title: params.title,
    ...(params.description ? { description: params.description } : {}),
    team_snapshot_json: params.teamSnapshotJson,
    ...(params.resonanceMagicName ? { resonance_magic_name: params.resonanceMagicName } : {}),
    tags: params.tags,
    // 编辑时带新快照必须同时带新分析（服务端：快照变了没带分析 ⇒ 清空旧快照，防错配）
    ...(params.analysisJson ? { analysis_json: params.analysisJson } : {}),
  });
}

/** DELETE /social/lineups/{id} — 软删除广场记录（A8 取消分享/彻底删除共用；仅作者） */
export async function deleteSharedLineup(lineupId: string): Promise<void> {
  await client.delete(`/social/lineups/${encodeURIComponent(lineupId)}`);
}
