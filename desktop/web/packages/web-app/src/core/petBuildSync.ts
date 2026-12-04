/**
 * 精灵配置云同步（对齐 Flutter pet_build_sync_provider 三模式 + pet_build_sync_api_client 真协议）
 *
 * 2026-09-06 起切换为 Rust battle-server 私有同步协议（rs_routes.txt:112-114；
 * core/battle-server/src/lib.rs:438-440，契约见 routes/team_sync.rs parse_pet_build_spec）：
 * - 全量上传：POST /pet-builds/sync（{pet_builds[]} 全量替换服务端，单事务失败回滚）
 * - 增量上传：POST /pet-builds/incremental（{upserts, deletes}）。Web 无 is_dirty 脏标记，
 *   删除检出采用「上次上传快照」对比：deletes = 上次成功上传的 pet_build_uid 集 − 当前本地 uid 集
 *   （对齐 Flutter 增量语义：upserts 幂等 UPSERT + 已删除 UID 墓碑删除；快照即墓碑的持久等价物，
 *   上传成功后更新快照，失败不更新下次重算）；云端多余且不在快照的记录保留
 * - 从云端恢复：GET /pet-builds → SavedPetBuildSpec → 版本校验（pack_family_id 必须一致，
 *   版本号双方齐备时不一致跳过）→ 反查本地图鉴还原 PetBuild → 覆盖本地全部配置（页面侧二次确认）
 *
 * 同步主键：pet_build_uid = `web_<本地 build.id>` 确定性派生——重复上传不产生重复云端记录，
 * 恢复时去前缀还原本地 id（跨会话稳定）；跨端记录（Android/Flutter 侧 uid）恢复时生成新本地 id。
 *
 * 失败语义（勿静默丢数据）：网络/服务端错误一律向上 throw（PetBuildListPage 统一 catch 提示），
 * 不回退到旧 /social/pet-builds 投稿端点——私有养成配置误投公开广场属数据安全事故。
 * 注意：旧版经 /social/pet-builds 投稿端点同步的数据在广场域，不在私有同步域，切换后需重新上传一次。
 *
 * 分层说明：同步为独立协议域（非 social 投稿域），受本任务文件边界约束未在 api/ 新增封装，
 * 直接复用 client.ts 实例（统一鉴权注入 + 401 刷新拦截器，等价 Flutter withAuth）。
 *
 * ✅ 符合 L1-001（纯逻辑层，无 UI 依赖）、L2-004（核心可独立测试）
 */
import { loadBuilds, persistBuilds, type PetBuild } from '../data/petBuildStore';
import { normalizeBallTypeKey } from '../data/petBuildBalls';
import { decideMissingRemote, decideTeamMerge } from '../lib/teamMerge';
import { loadPetCatalog, type PetFamily, type PetFormEntry } from '../data/petCatalog';
import { loadSkillCatalog, type SkillEntry } from '../data/skillCatalog';
import { seedDataSource } from '../data/seedDataSource';
import i18n from '../i18n';
import client from '../api/client';

/** 上次同步时间存储 key */
const LAST_SYNC_KEY = 'loy.builds.lastSyncAt.v1';

/** 上次成功上传的 pet_build_uid 快照（增量 deletes 墓碑的持久等价物，见文件头注释） */
const LAST_UPLOADED_UIDS_KEY = 'loy.builds.lastUploadedUids.v1';

/** 数据包族标识（对齐 assets/seed_data/manifest.json pack_family_id；同 formationTemplates.PACK_FAMILY_ID） */
const PACK_FAMILY_ID = 'com.loyshowdown.official';

/** Web 侧同步主键前缀（pet_build_uid = 前缀 + 本地 build.id） */
const UID_PREFIX = 'web_';

/** 读取上次同步时间（null = 从未同步） */
export function readLastSyncAt(): string | null {
  try {
    return localStorage.getItem(LAST_SYNC_KEY);
  } catch {
    return null;
  }
}

/** 记录同步时间 */
export function writeLastSyncAt(iso: string): void {
  try {
    localStorage.setItem(LAST_SYNC_KEY, iso);
  } catch {
    // 存储不可用静默
  }
}

/** 读取上次上传 uid 快照（null = 从未成功上传，无法判定删除） */
function readLastUploadedUids(): string[] | null {
  try {
    const raw = localStorage.getItem(LAST_UPLOADED_UIDS_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as unknown;
    return Array.isArray(parsed) ? parsed.filter((u): u is string => typeof u === 'string') : null;
  } catch {
    return null;
  }
}

/** 写入上次上传 uid 快照（仅上传/恢复成功后调用） */
function writeLastUploadedUids(uids: string[]): void {
  try {
    localStorage.setItem(LAST_UPLOADED_UIDS_KEY, JSON.stringify(uids));
  } catch {
    // 存储不可用静默（下次增量退化为只加不删，不阻塞上传）
  }
}

/** 服务端 SavedPetBuildSpec（对齐 core/battle-protocol models/saved_pet_build_spec.rs + parse_pet_build_spec 请求字段） */
interface SavedPetBuildSpecDTO {
  pet_build_uid: string;
  build_name?: string | null;
  /** 包内形态 id（字符串形态；Flutter：packetFormId ?? formUid） */
  form_id: string;
  /** 技能名列表（协议以名称为跨端外键，Flutter effectiveSkills.map(name)） */
  skill_ids: string[];
  nature_name?: string | null;
  /** 属性英文名（如 'fire'）或 'leader'；null = 无血脉 */
  bloodline?: string | null;
  ball_type?: string | null;
  iv_hp: number;
  iv_attack: number;
  iv_magic_attack: number;
  iv_defense: number;
  iv_magic_defense: number;
  iv_speed: number;
  tags?: string[];
  pack_family_id: string;
  pack_version: string;
  /** A2 宽松恢复兜底：精灵名 + 形态名（formId 反查失败时按名称匹配） */
  pet_name?: string | null;
  form_name?: string | null;
  // ── ADR-186 v1.1：跨端版本令牌 + 不可伪造形态锚 + 投稿元数据 ──
  /** 客户端最后修改时间（epoch 毫秒；服务端原样镜像，合并版本令牌）。 */
  updated_at_ms?: number;
  /** 原游戏精灵 ID（跨端唯一；form_id 各端算法不同，恢复时此字段优先）。 */
  game_base_conf_id?: number | null;
  is_shared?: boolean;
  shared_build_id?: string | null;
  publish_title?: string | null;
  publish_description?: string | null;
  /**
   * 完整 spec 的无损载体（ADR-186 v1.1）。
   *
   * 为什么需要：服务端 `GET /pet-builds` 只回显固定列（不含 updated_at_ms / 标签 / 分享状态 /
   * pet_name），但 `canonical_json` 列原样存取 ⇒ 上传时把完整 spec 塞进去，拉取侧优先解析它。
   * 零服务端改动，也不引入近似字段。
   */
  canonical_json?: string | null;
}

/** GET /pet-builds 单条记录（spec + updated_at 元数据，对齐服务端 list_saved_pet_builds 回显） */
interface CloudPetBuildDTO extends SavedPetBuildSpecDTO {
  updated_at?: string;
}

/** POST /pet-builds/sync 成功响应 */
interface SyncPushResponse {
  synced_at?: string;
  count?: number;
}

/** POST /pet-builds/incremental 成功响应 */
interface SyncIncrementalResponse {
  synced_at?: string;
  upserted?: number;
  deleted?: number;
}

/** 单次同步操作所需的名称索引（技能 id↔名，协议技能字段为名称） */
interface SkillNameIndex {
  nameById: Map<number, string>;
  idByName: Map<string, number>;
}

async function loadSkillNameIndex(): Promise<SkillNameIndex> {
  const skills: SkillEntry[] = await loadSkillCatalog();
  return {
    nameById: new Map(skills.map((s) => [s.id, s.name])),
    idByName: new Map(skills.map((s) => [s.name, s.id])),
  };
}

/** 数据包版本（manifest 缺失回退 ''；版本校验对双方齐备才生效） */
async function loadPackVersion(): Promise<string> {
  const manifest = await seedDataSource.loadManifest().catch(() => null);
  return typeof manifest?.pack_version === 'string' ? manifest.pack_version : '';
}

/** 血脉 Web 存储格式（'' / 'type:xxx' / 'leader'）→ 协议格式（null / 属性名 / 'leader'） */
function bloodlineToSpec(v: string | null | undefined): string | null {
  if (!v) return null;
  if (v === 'leader') return 'leader';
  return v.startsWith('type:') ? v.slice(5) : v;
}

/** 协议格式 → Web 存储格式（未知属性名原样带 type: 前缀保留，与上传可逆） */
function bloodlineFromSpec(v: string | null | undefined): string | null {
  if (!v) return null;
  if (v === 'leader') return 'leader';
  return `type:${v}`;
}

/**
 * 本地 id → 云端 `pet_build_uid`（ADR-186 v1.1：跨端身份稳定）。
 *
 * - Web 本地新建 id（`build_*` / `build_sync_*`）仍加 `web_` 前缀（历史契约）；
 * - 已是跨端 uid（`pb_*` 等）**原样上行**——旧实现给导入记录也套 `web_` 前缀，
 *   会在云端制造重复记录、且编辑无法回到原记录。
 */
function uidForBuild(b: PetBuild): string {
  if (b.id.startsWith(UID_PREFIX)) return b.id;
  if (b.id.startsWith('pb_')) return b.id;
  return `${UID_PREFIX}${b.id}`;
}

/** 云端 uid → 本地 id（Web 前缀去掉；跨端记录保留原 uid，保证后续编辑/删除闭环）。 */
function localIdForUid(uid: string): string {
  return uid.startsWith(UID_PREFIX) ? uid.slice(UID_PREFIX.length) : uid;
}

/** 本地 PetBuild → SavedPetBuildSpec（对齐 Flutter PetBuildAdapter.toSavedPetBuildSpec） */
function toSpec(
  b: PetBuild,
  family: PetFamily | null,
  names: SkillNameIndex,
  packVersion: string,
): SavedPetBuildSpecDTO {
  // PetBuild.formId 既有语义 = family.forms 下标（PetBuildEditPage 写入/消费一致）
  const form = family ? family.forms[b.formId ?? 0] ?? family.mainForm : null;
  const spec: SavedPetBuildSpecDTO = {
    pet_build_uid: uidForBuild(b),
    // ADR-186 v1.1：版本令牌 + 游戏 ID + 投稿元数据（旧 spec 缺这些 ⇒ 跨端只能按名对位、分享状态丢）
    updated_at_ms: b.updatedAt > 0 ? b.updatedAt : Date.now(),
    game_base_conf_id: form?.gameBaseConfId ?? null,
    is_shared: b.isShared === true,
    shared_build_id: b.sharedBuildId ?? null,
    publish_title: b.publishTitle ?? null,
    publish_description: b.publishDescription ?? null,
    build_name: b.description?.trim() ?? '',
    form_id: form ? String(form.formId) : '',
    skill_ids: b.skills
      .map((id) => names.nameById.get(id) ?? '')
      .filter((n) => n.length > 0),
    nature_name: b.nature ?? null,
    bloodline: bloodlineToSpec(b.bloodline),
    ball_type: normalizeBallTypeKey(b.ballType),
    iv_hp: b.ivs?.hp ?? 0,
    iv_attack: b.ivs?.attack ?? 0,
    iv_magic_attack: b.ivs?.magicAttack ?? 0,
    iv_defense: b.ivs?.defense ?? 0,
    iv_magic_defense: b.ivs?.magicDefense ?? 0,
    iv_speed: b.ivs?.speed ?? 0,
    tags: b.tags ?? [],
    pack_family_id: PACK_FAMILY_ID,
    pack_version: packVersion,
    pet_name: form?.petName ?? b.petName,
    form_name: form?.formName ?? '',
  };
  // 服务端 GET 只回显固定列：完整 spec 进 canonical_json（原样存取，拉取侧优先解析）
  (spec as { canonical_json?: string }).canonical_json = JSON.stringify(spec);
  return spec;
}

/**
 * GET 行 → 完整 spec（canonical_json 优先，缺省回落固定列）。
 * canonical_json 是上传侧塞进去的完整 spec，字段名与顶层一致。
 */
function effectiveRow(row: CloudPetBuildDTO): CloudPetBuildDTO {
  const raw = row.canonical_json;
  if (typeof raw !== 'string' || raw.length === 0) return row;
  try {
    const parsed = JSON.parse(raw) as Partial<CloudPetBuildDTO>;
    if (!parsed || typeof parsed !== 'object') return row;
    // canonical 是上传侧写入的**完整 spec**：以它为准；只有它是「固定列专有」的字段
    // （updated_at / canonical_json 自身）与缺失兜底才用顶层值。
    return {
      ...parsed,
      updated_at: row.updated_at,
      canonical_json: row.canonical_json,
      pet_build_uid: parsed.pet_build_uid || row.pet_build_uid,
      form_id: parsed.form_id || row.form_id || '',
      skill_ids: parsed.skill_ids?.length ? parsed.skill_ids : row.skill_ids ?? [],
      pack_family_id: parsed.pack_family_id || row.pack_family_id || '',
      pack_version: parsed.pack_version || row.pack_version || '',
    } as CloudPetBuildDTO;
  } catch {
    return row;
  }
}

/** SavedPetBuildSpec → 本地 PetBuild（对齐 Flutter _savedSpecToPetBuild 反向适配；失败返回 null 计入 skipped） */
function buildFromSpec(
  row: CloudPetBuildDTO,
  catalog: PetFamily[],
  names: SkillNameIndex,
): PetBuild | null {
  // 0) ADR-186 v1.1：游戏原始 ID 优先（跨端唯一；form_id 各端算法不同）
  let family: PetFamily | null = null;
  let form: PetFormEntry | null = null;
  if (typeof row.game_base_conf_id === 'number' && row.game_base_conf_id > 0) {
    for (const c of catalog) {
      const f = c.forms.find((x) => x.gameBaseConfId === row.game_base_conf_id);
      if (f) {
        family = c;
        form = f;
        break;
      }
    }
  }
  // 1) form_id 反查：优先包内形态 id（数字），其次 formUid（跨端记录），对齐 Flutter 双索引
  const formIdInt = /^\d+$/.test(row.form_id ?? '') ? parseInt(row.form_id, 10) : null;
  if (!family && formIdInt != null) {
    for (const c of catalog) {
      const f = c.forms.find((x) => x.formId === formIdInt);
      if (f) {
        family = c;
        form = f;
        break;
      }
    }
  }
  if (!family && row.form_id) {
    for (const c of catalog) {
      const f = c.forms.find((x) => x.formUid != null && x.formUid === row.form_id);
      if (f) {
        family = c;
        form = f;
        break;
      }
    }
  }
  // 2) A2 宽松兜底：pet_name + form_name 按名称匹配（上传时携带的恢复路径）
  if (!family) {
    const petName = row.pet_name ?? '';
    if (petName) {
      for (const c of catalog) {
        if (c.mainForm.petName !== petName && c.name !== petName) continue;
        family = c;
        form = (row.form_name ? c.forms.find((x) => x.formName === row.form_name) : null) ?? c.mainForm;
        break;
      }
    }
  }
  if (!family || !form) return null;

  return {
    // 跨端 uid 原样保留为本地 id（编辑/删除才能回到同一条云端记录）
    id: localIdForUid(row.pet_build_uid),
    petId: family.id,
    petName: form.petName,
    type: form.primaryType,
    formId: Math.max(0, family.forms.indexOf(form)),
    nature: row.nature_name ?? null,
    ivs: {
      hp: row.iv_hp ?? 0,
      attack: row.iv_attack ?? 0,
      magicAttack: row.iv_magic_attack ?? 0,
      defense: row.iv_defense ?? 0,
      magicDefense: row.iv_magic_defense ?? 0,
      speed: row.iv_speed ?? 0,
    },
    bloodline: bloodlineFromSpec(row.bloodline),
    ballType: normalizeBallTypeKey(row.ball_type),
    skills: (row.skill_ids ?? [])
      .map((n) => names.idByName.get(n))
      .filter((id): id is number => id != null)
      .slice(0, 4),
    description: row.build_name ?? '',
    tags: Array.isArray(row.tags) ? row.tags.filter((t): t is string => typeof t === 'string') : [],
    isShared: row.is_shared === true,
    sharedBuildId: typeof row.shared_build_id === 'string' ? row.shared_build_id : null,
    publishTitle: typeof row.publish_title === 'string' ? row.publish_title : '',
    publishDescription: typeof row.publish_description === 'string' ? row.publish_description : '',
    // 版本令牌：客户端时间优先（服务端 updated_at 只是收到时刻，离线晚推送会污染）
    updatedAt:
      (typeof row.updated_at_ms === 'number' && row.updated_at_ms > 0
        ? row.updated_at_ms
        : Date.parse(row.updated_at ?? '')) || Date.now(),
  };
}

/** 全量上传（本地→云端，POST /pet-builds/sync 全量替换；返回结果文案） */
export async function syncUploadAll(catalog: PetFamily[]): Promise<string> {
  const builds = loadBuilds();
  if (builds.length === 0) return i18n.t('pet_build_sync_empty_local');
  const [names, packVersion] = await Promise.all([loadSkillNameIndex(), loadPackVersion()]);
  const specs = builds.map((b) => toSpec(b, catalog.find((c) => c.id === b.petId) ?? null, names, packVersion));
  const { data } = await client.post<SyncPushResponse>('/pet-builds/sync', { pet_builds: specs });
  // 全量替换后云端=本地，快照对齐本次上传集（增量 deletes 判定基线）
  writeLastUploadedUids(specs.map((s) => s.pet_build_uid));
  writeLastSyncAt(data.synced_at || new Date().toISOString());
  return i18n.t('pet_build_sync_uploaded_format', { count: data.count ?? specs.length });
}

/** 增量上传（POST /pet-builds/incremental：本地全量幂等 UPSERT + 快照对比检出的已删除 uid 墓碑；返回结果文案） */
export async function syncUploadShared(catalog: PetFamily[]): Promise<string> {
  const builds = loadBuilds();
  const [names, packVersion] = await Promise.all([loadSkillNameIndex(), loadPackVersion()]);
  const specs = builds.map((b) => toSpec(b, catalog.find((c) => c.id === b.petId) ?? null, names, packVersion));
  const currentUids = specs.map((s) => s.pet_build_uid);
  // 删除墓碑：上次成功上传过（快照存在）且本次本地已不存在的 uid
  const lastUids = readLastUploadedUids();
  const deletes = lastUids ? lastUids.filter((u) => !currentUids.includes(u)) : [];
  // 对齐 Flutter：upserts 与 deletes 双空才跳过（本地清空但有待同步删除时仍需发请求）
  if (specs.length === 0 && deletes.length === 0) {
    return i18n.t('pet_build_sync_nothing');
  }
  const { data } = await client.post<SyncIncrementalResponse>('/pet-builds/incremental', {
    upserts: specs,
    deletes,
  });
  // 成功后才更新快照：失败保留旧快照，下次增量重算同一批删除
  writeLastUploadedUids(currentUids);
  writeLastSyncAt(data.synced_at || new Date().toISOString());
  const deletedPart = deletes.length > 0 ? i18n.t('pet_build_sync_deleted_part', { count: data.deleted ?? deletes.length }) : '';
  return i18n.t('pet_build_sync_incremental_done', { upserted: data.upserted ?? specs.length, deletedPart });
}

/** 从云端恢复（GET /pet-builds → 覆盖本地全部配置；返回恢复结果） */
export async function restoreFromCloud(catalog: PetFamily[]): Promise<{ restored: number; skipped: number }> {
  const { data } = await client.get<{ pet_builds?: CloudPetBuildDTO[] }>('/pet-builds');
  const rows = (data.pet_builds ?? []).map(effectiveRow);
  const [names, manifest] = await Promise.all([
    loadSkillNameIndex(),
    seedDataSource.loadManifest().catch(() => null),
  ]);
  const localFamilyId = typeof manifest?.pack_family_id === 'string' ? manifest.pack_family_id : PACK_FAMILY_ID;
  const localVersion = typeof manifest?.pack_version === 'string' ? manifest.pack_version : '';
  const restoredBuilds: PetBuild[] = [];
  let skipped = 0;
  for (const row of rows) {
    // 脏数据：uid 为空跳过（对齐 Flutter getPetBuilds 解析守卫）
    if (!row.pet_build_uid) {
      skipped++;
      continue;
    }
    // 版本校验（对齐 Flutter）：pack_family_id 不同 = 完全不同体系必跳；
    // 同族且双方版本号齐备但不一致跳过（缺版本视为旧记录放行）
    if (row.pack_family_id !== localFamilyId) {
      skipped++;
      continue;
    }
    if (row.pack_version && localVersion && row.pack_version !== localVersion) {
      skipped++;
      continue;
    }
    const b = buildFromSpec(row, catalog, names);
    if (b) restoredBuilds.push(b);
    else skipped++;
  }
  persistBuilds(restoredBuilds); // 覆盖本地全部（对齐 Flutter 恢复语义；页面侧已有二次确认）
  // 恢复后本地=云端，快照对齐云端 uid 集（避免下次增量把本地多出的跨端记录误判为删除）
  writeLastUploadedUids(rows.filter((r) => r.pet_build_uid).map((r) => r.pet_build_uid));
  writeLastSyncAt(new Date().toISOString());
  return { restored: restoredBuilds.length, skipped };
}


// ── 自动同步（ADR-186 v1.1）：拉取 → 合并 → 上传 ─────────────────────────────

/** 在飞互斥（页面/启动/保存同时触发时合并为一次）。 */
let petBuildSyncInflight = false;

/** 水位：上次同步时的本机时钟（毫秒）与见过的最大远端令牌（毫秒）。 */
const SYNC_LOCAL_MS_KEY = 'loy.builds.sync.local_ms';
const SYNC_REMOTE_MS_KEY = 'loy.builds.sync.remote_ms';
const SYNC_ALGO_KEY = 'loy.builds.sync.algo';
/** 2 = 版本令牌 + 游戏 ID + 投稿元数据 + 跨端 id 保真（ADR-186 v1.1）。 */
const SYNC_ALGO_VERSION = 2;

function readNum(key: string): number {
  try {
    const v = Number(localStorage.getItem(key) ?? 0);
    return Number.isFinite(v) && v > 0 ? v : 0;
  } catch {
    return 0;
  }
}

function writeNum(key: string, value: number): void {
  try {
    localStorage.setItem(key, String(value));
  } catch {
    /* 存储不可用：不影响主流程 */
  }
}

/** 云端行的版本令牌（客户端修改时间优先，旧数据回落服务端时间）。 */
function rowToken(row: CloudPetBuildDTO): number {
  if (typeof row.updated_at_ms === 'number' && row.updated_at_ms > 0) return row.updated_at_ms;
  const parsed = Date.parse(row.updated_at ?? '');
  return Number.isFinite(parsed) ? parsed : 0;
}

/**
 * **精灵配置自动同步**（与队伍同规则，ADR-186 v1.1）。
 *
 * 1. 拉取 GET /pet-builds；
 * 2. 合并（团队级 LWW，决策复用 `lib/teamMerge`）：
 *    - 云端有、本地无 ⇒ 导入（保留云端 uid 与时间）；
 *    - 云端自上次同步后变过 ⇒ 本地更新则保留（随后上传），否则云端覆盖；
 *    - 云端无、本地有且本地自上次同步后未动过（且曾上传过）⇒ 跟随删除；
 * 3. 上传：本地全量 upsert（幂等）+ 快照对比出的删除 UID；
 * 4. 成功才更新水位与「最近同步」。
 *
 * 旧实现只有「全量覆盖恢复」+「只推增量」两个手动按钮：拉不回别端修改，删除也不跨端。
 */
export async function syncPetBuildsNow(): Promise<void> {
  if (petBuildSyncInflight) return;
  petBuildSyncInflight = true;
  try {
    const catalog = await loadPetCatalog();
    const { data } = await client.get<{ pet_builds?: CloudPetBuildDTO[] }>('/pet-builds');
    // 服务端只回显固定列：先经 canonical_json 还原完整 spec（令牌/元数据/名称都在这）
    const rows = (data.pet_builds ?? []).map(effectiveRow).filter((r) => !!r.pet_build_uid);
    const [names, manifest] = await Promise.all([
      loadSkillNameIndex(),
      seedDataSource.loadManifest().catch(() => null),
    ]);
    const localFamilyId = typeof manifest?.pack_family_id === 'string' ? manifest.pack_family_id : PACK_FAMILY_ID;
    const localVersion = typeof manifest?.pack_version === 'string' ? manifest.pack_version : '';
    const local = loadBuilds();
    const localByUid = new Map(local.map((b) => [uidForBuild(b), b]));
    const remoteIds = new Set(rows.map((r) => r.pet_build_uid as string));
    const lastLocal = readNum(SYNC_LOCAL_MS_KEY);
    const algo = readNum(SYNC_ALGO_KEY);
    const lastRemote = algo < SYNC_ALGO_VERSION ? 0 : readNum(SYNC_REMOTE_MS_KEY);
    const snapshot = readLastUploadedUids();
    let maxRemote = lastRemote;
    let imported = 0;
    let updatedLocal = 0;
    let deletedLocal = 0;
    let next = [...local];

    for (const row of rows) {
      // 数据包族/版本校验（与恢复语义一致：不同体系/版本不迁移，跳过）
      if (row.pack_family_id !== localFamilyId) continue;
      if (row.pack_version && localVersion && row.pack_version !== localVersion) continue;
      const token = rowToken(row);
      if (token > maxRemote) maxRemote = token;
      const localBuild = localByUid.get(row.pet_build_uid);
      if (!localBuild) {
        const build = buildFromSpec(row, catalog, names);
        if (!build) continue;
        next.push(build);
        imported += 1;
        continue;
      }
      const action = decideTeamMerge({
        hasLocal: true,
        remoteToken: token,
        localUpdatedAtSec: Math.floor(localBuild.updatedAt / 1000),
        isDirty: false, // Web 无脏标记：以「本地是否比水位新」判定（decide 内部已覆盖）
        lastSyncLocalMs: lastLocal,
        lastSyncRemoteMs: lastRemote,
      });
      if (action === 'none' || action === 'keep-local') continue;
      const build = buildFromSpec(row, catalog, names);
      if (!build) continue;
      const idx = next.findIndex((b) => b.id === localBuild.id);
      if (idx < 0) continue;
      // 培养参数（2026-10-26）当前只存本地：云端 SavedPetBuildSpec 未扩列，
      // 云端覆盖时保留本地三轴，避免每次自动同步把 PVE 推荐窗口打回默认（DBT-DATA-050）。
      next[idx] = {
        ...build,
        level: localBuild.level,
        breakthroughStage: localBuild.breakthroughStage,
        growthLevel: localBuild.growthLevel,
      };
      updatedLocal += 1;
    }

    // 云端删除 → 本地跟随（仅「曾上传过 + 本地自上次同步后未动过」）
    if (lastLocal > 0 && snapshot) {
      const snapshotSet = new Set(snapshot);
      next = next.filter((b) => {
        const uid = uidForBuild(b);
        if (remoteIds.has(uid)) return true;
        const action = decideMissingRemote({
          hasLocal: true,
          localUpdatedAtSec: Math.floor(b.updatedAt / 1000),
          isDirty: !snapshotSet.has(uid), // 从未上传过 = 视为「本地新增」，保留并上传
          lastSyncLocalMs: lastLocal,
        });
        if (action === 'delete-local') {
          deletedLocal += 1;
          return false;
        }
        return true;
      });
    }

    if (imported || updatedLocal || deletedLocal) persistBuilds(next);

    // 上传：全量本地 upsert（幂等）+ 快照对比出的删除
    const specs = next.map(
      (b) => toSpec(b, catalog.find((c) => c.id === b.petId) ?? null, names, localVersion),
    );
    const currentUids = specs.map((sp) => sp.pet_build_uid);
    const deletes = (snapshot ?? []).filter((u) => !currentUids.includes(u));
    if (specs.length > 0 || deletes.length > 0) {
      await client.post<SyncIncrementalResponse>('/pet-builds/incremental', {
        upserts: specs,
        deletes,
      });
      // 成功后更新快照（删除墓碑的等价物）与时间
      writeLastUploadedUids(currentUids);
    }
    const nowIso = new Date().toISOString();
    writeLastSyncAt(nowIso);
    writeNum(SYNC_LOCAL_MS_KEY, Date.now());
    writeNum(SYNC_REMOTE_MS_KEY, maxRemote);
    writeNum(SYNC_ALGO_KEY, SYNC_ALGO_VERSION);
    void imported;
    void updatedLocal;
    void deletedLocal;
  } finally {
    petBuildSyncInflight = false;
  }
}
