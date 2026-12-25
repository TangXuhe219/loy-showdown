/**
 * 精灵配置数据层（本地存储）
 *
 * 对齐 Flutter PetBuild 模型核心字段：
 * - 精灵（petId/petName/type）+ 性格（nature）+ 技能（skills）+ 配置描述（description）
 *
 * Flutter 数据经 petBuildProvider（本地 + 云端同步）；Web 端先本地持久化（localStorage），
 * 云端同步后续接入（见 known_gaps）。
 *
 * ✅ 符合 L1-001（数据层独立）、L1-008（存储 key 集中）
 */
import { loadPetCatalog, type PetFormEntry } from './petCatalog';
import { loadSkillCatalog, type SkillEntry } from './skillCatalog';
import { safeStorage } from '../utils/safeStorage';
import { normalizeBallTypeKey } from './petBuildBalls';
import { canonicalSkillGameId } from './skillNameFixes';

/** 精灵配置 */
export interface PetBuild {
  id: string;
  /** 精灵家族 id（petCatalog） */
  petId: number;
  petName: string;
  /** 主属性（用于列表筛选/展示） */
  type: string;
  /** 形态 id（缺省 undefined = 主形态；对齐 Flutter selectedFormUid） */
  formId?: number | null;
  /** 性格名（对齐 Flutter nature） */
  nature: string | null;
  /** 个体值加点（内部 ×6；缺省 undefined = 未设置） */
  ivs?: Partial<Record<'hp' | 'attack' | 'magicAttack' | 'defense' | 'magicDefense' | 'speed', number>>;
  /** 培养参数（2026-10-26 · 公式 v2）：等级 1~60 / 突破星级 0~8 / 成长等级。
   *  缺省 = PVP 标准口径（60 级 / 5 星 / 成长 50），由 UI 经 cultivationRules() 兜底。
   *  当前仅本地持久化 + PVE 验证规划器消费；云端 SavedPetBuildSpec 未扩列（DBT-DATA-050）。 */
  level?: number;
  breakthroughStage?: number;
  growthLevel?: number;
  /** 血脉（null=无 / 'leader' / 'type:属性'） */
  bloodline?: string | null;
  /** 咕噜球类型（仅「契约的形状」特性精灵） */
  ballType?: string | null;
  /** 技能 id 列表（最多 4） */
  skills: number[];
  /** 配置描述（Flutter：配置描述输入框，留空自动以『精灵名·形态名』为标题） */
  description: string;
  /** 配置标签（对齐 Flutter kPetBuildDefaultTags；云端同步） */
  tags: string[];
  /** 公开/私有模式（true = 已投稿到精灵配置广场） */
  isShared?: boolean;
  /** 广场投稿 id（发布成功后回写；重新发布/更新用） */
  sharedBuildId?: string | null;
  /** 发布标题（公开模式；对齐 Flutter publishTitle） */
  publishTitle?: string;
  /** 投稿描述（公开模式；对齐 Flutter publishDescription） */
  publishDescription?: string;
  updatedAt: number;
}

const STORAGE_KEY = 'loy.builds.v1';

/** 配置默认标签（对齐 Flutter kPetBuildDefaultTags）。
 *  2026-11-21 补「搬运」：与「转载」同义（用户裁定打任一词、筛任一词都要能搜到；
 *  服务端 expand_tag_synonyms 展开同组匹配）。 */
export const kPetBuildDefaultTags = ['常规', '攻速流', '坦克', '辅助', '原创', '转载', '搬运'];

/** 加载全部配置 */
export function loadBuilds(): PetBuild[] {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    // 读边界归一咕噜球键（Android 旧 PascalCase → canonical key）+ 技能 id 收敛协议 id
    // （2026-12-25：技能目录已按协议 id 归一，旧存档里的 7999xxx 需同步映射）。
    return (parsed as PetBuild[]).map((b) => ({
      ...b,
      ballType: normalizeBallTypeKey(b.ballType),
      skills: (Array.isArray(b.skills) ? b.skills : []).map((id) => canonicalSkillGameId(id)).filter((id) => id > 0),
    }));
  } catch {
    return [];
  }
}

/** 持久化全部配置 */
export function persistBuilds(builds: PetBuild[]): void {
  safeStorage.setItem(STORAGE_KEY, JSON.stringify(builds));
}

/** 新建空配置（默认精灵 + 默认名称；血脉默认取形态首个系别——游戏不存在「无血脉」） */
export function createBuild(petId: number, petName: string, type: string): PetBuild {
  return {
    id: `build_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`,
    petId,
    petName,
    type,
    nature: null,
    // 2026-11-20 用户口径：默认血脉 = 首个系别（proto PBT_COMMON=1）；性格/个体/技能仍不预置
    bloodline: type ? `type:${type}` : null,
    skills: [],
    description: '',
    tags: [],
    updatedAt: Date.now(),
  };
}

/** 满个体值版本（发布到广场时快照用；对齐 Flutter withMaxIvs 语义：六维全 60） */
export function withMaxIvs(build: PetBuild): PetBuild {
  return {
    ...build,
    ivs: {
      hp: 60,
      attack: 60,
      magicAttack: 60,
      defense: 60,
      magicDefense: 60,
      speed: 60,
    },
  };
}

/** IV 加点字段 → 中文属性名（对齐 Flutter iv_boosted_stats 的中文口径与固定顺序） */
const IV_BOOST_LABELS: Array<[keyof NonNullable<PetBuild['ivs']>, string]> = [
  ['hp', '生命'],
  ['attack', '物攻'],
  ['magicAttack', '魔攻'],
  ['defense', '物防'],
  ['magicDefense', '魔防'],
  ['speed', '速度'],
];

/**
 * 构造发布用快照 JSON（对齐服务端 CreatePetBuildRequest.build_snapshot_json，
 * 服务端读取 pet_name / types；其余字段供详情页展示）。
 *
 * 快照契约（2026-09-08 对齐 Flutter pet_build_share_provider._buildBuildSnapshot）：
 * - 跨端键：pet_form_uid / nature_name / iv_boosted_stats / skill_uids / skill_names /
 *   skill_types / bloodline_type / bloodline_element（Flutter PetBuildSnapshot.fromJson 消费）
 * - Web 遗留键：pet_name / form_name / types / nature / ivs / bloodline / ball_type /
 *   skills（读侧双兜底先例 PetBuildDetailPage，双写保持历史兼容）
 * - skills 写 game_skill_id（本地图鉴 id 与 game_skill_id 当前全量相等，读侧按
 *   本地 id 反查不受影响；数据源分化后仍按契约成立）
 * - ivs 写用户实际加点项（选中项 60），Flutter 语义 = 加点项加满、其余 0
 * - 图鉴/技能目录加载失败时降级为仅 Web 遗留键（不阻塞发布主流程）
 */
export async function buildSnapshotJson(build: PetBuild, petTypes: string[]): Promise<string> {
  let form: PetFormEntry | null = null;
  let skillByLocalId = new Map<number, SkillEntry>();
  try {
    const [catalog, skills] = await Promise.all([loadPetCatalog(), loadSkillCatalog()]);
    const family = catalog.find((f) => f.id === build.petId);
    // 形态解析：formId 精确反查，缺省回退家族主形态（对齐 exportLineupCode 口径）
    form = family
      ? ((build.formId != null ? family.forms.find((f) => f.formId === build.formId) : undefined) ??
        family.mainForm)
      : null;
    skillByLocalId = new Map(skills.map((s) => [s.id, s]));
  } catch {
    // 目录不可用：仅落 Web 遗留基础字段
  }

  const canonicalSkillOf = (sid: number) => skillByLocalId.get(canonicalSkillGameId(sid)) ?? null;
  const resolved = [0, 1, 2, 3].map((i) => (build.skills[i] != null ? canonicalSkillOf(build.skills[i]) : null));
  const skillUids = resolved.map((s) => s?.skillUid ?? null);
  const skillNames = resolved.map((s) => s?.name ?? null);
  const skillTypes = resolved.map((s) => s?.type ?? null);
  const bloodline = build.bloodline ?? null;
  const bloodlineType = bloodline === 'leader' ? 'leader' : bloodline?.startsWith('type:') ? 'type' : null;
  const bloodlineElement = bloodlineType === 'type' && bloodline ? bloodline.slice(5) : null;
  const ivBoostedStats = IV_BOOST_LABELS.filter(([k]) => (build.ivs?.[k] ?? 0) > 0).map(([, label]) => label);

  const snapshot: Record<string, unknown> = {
    pet_name: build.petName,
    form_name: form?.formName ?? '',
    types: petTypes,
    nature: build.nature,
    // 用户实际加点项（Flutter：投稿按所选加点项加满；未选项不落值）
    ivs: build.ivs ?? {},
    // 培养参数（2026-10-26）：广场/跨端消费者只读；未设置不落键（L1-019 不造默认值）
    ...(build.level != null ? { level: build.level } : {}),
    ...(build.breakthroughStage != null ? { breakthrough_stage: build.breakthroughStage } : {}),
    ...(build.growthLevel != null ? { growth_level: build.growthLevel } : {}),
    bloodline,
    ball_type: build.ballType ?? null,
    // game_skill_id（本地 id 未收录时原样透传，历史兼容）
    skills: build.skills.map((sid) => canonicalSkillOf(sid)?.gameSkillId ?? canonicalSkillGameId(sid)),
  };
  if (form?.formUid) snapshot.pet_form_uid = form.formUid;
  if (build.nature) snapshot.nature_name = build.nature;
  if (ivBoostedStats.length > 0) snapshot.iv_boosted_stats = ivBoostedStats;
  if (bloodlineType) {
    snapshot.bloodline_type = bloodlineType;
    if (bloodlineElement) snapshot.bloodline_element = bloodlineElement;
  }
  if (resolved.some((s) => s != null)) {
    snapshot.skill_uids = skillUids;
    snapshot.skill_names = skillNames;
    snapshot.skill_types = skillTypes;
  }
  return JSON.stringify(snapshot);
}

/** 保存配置（新增或更新，按 updatedAt 排序返回） */
export function saveBuild(builds: PetBuild[], build: PetBuild): PetBuild[] {
  const normalized: PetBuild = { ...build, ballType: normalizeBallTypeKey(build.ballType) };
  const exists = builds.some((b) => b.id === normalized.id);
  const next = exists
    ? builds.map((b) => (b.id === normalized.id ? normalized : b))
    : [...builds, normalized];
  next.sort((a, b) => b.updatedAt - a.updatedAt);
  persistBuilds(next);
  return next;
}

/** 删除配置 */
export function deleteBuild(builds: PetBuild[], id: string): PetBuild[] {
  const next = builds.filter((b) => b.id !== id);
  persistBuilds(next);
  return next;
}

// ── 精灵配置「编辑草稿」（2026-09-14 新增，用户第七轮拍板：两页都补编辑草稿 + 编辑过程持续自动落盘） ──
//
// 用途：编辑/新建精灵配置时点技能描述里的「传动」跳去传动模拟页，返回后还原未保存的编辑内容
// （不丢已编辑内容；Web 编辑态全在 useState 内，页面卸载即丢，故必须落盘）。
// 与已保存配置（STORAGE_KEY = 'loy.builds.v1'）**分键存放**：草稿是未保存的中间态，
// 若混进 loadBuilds()，配置列表会多出用户在编辑页看到的「幽灵条目」。
//
// 归属键 sessionKey 取「入口参数」而非 build.id：
// - 编辑已有配置（?buildId=X）→ sessionKey = X（稳定，返回时可与当前编辑目标精确比对）
// - 新建配置（?petId=Y）→ sessionKey = `new:Y`（新建配置的 id 由 createBuild() 每次挂载随机生成，
//   用它做归属键会导致返回时必然不匹配 → 新建流程的编辑内容仍会丢）
//
// 还原时机：仅传动模拟页「返回{页面名}」按钮回跳时（该按钮 navigate(from, { state: { restoreDraft: true } })），
// 编辑页据此标记 + sessionKey 双重校验后才还原；从配置列表正常进入一律读已保存版本。

const BUILD_DRAFT_KEY = 'loy.build_draft.v1';

/** 精灵配置编辑草稿（未保存的中间态；build 为整配置快照，还原即 setBuild + setSlots） */
export interface BuildDraft {
  /** 归属键：编辑已有配置 = buildId；新建配置 = `new:${petId}`（见上方注释） */
  sessionKey: string;
  /** 编辑中的整配置快照（含 id：还原后保存仍写回同一条，不会另起新条目） */
  build: PetBuild;
  /** 公开/私有模式（编辑页独立 state，未存进 build.isShared，需一并还原） */
  isSharedMode: boolean;
  savedAt: number;
}

/** 由入口参数推导草稿归属键（buildId 优先；两者皆缺 → null，即该次进入不参与草稿） */
export function buildDraftSessionKey(buildId: string | null, petId: string | null): string | null {
  if (buildId) return buildId;
  if (petId) return `new:${petId}`;
  return null;
}

/**
 * 草稿是否有实际内容（技能 / 性格 / 血脉 / 个体值 / 描述 任一非空）。
 * 全空 → 视同无草稿：避免「只是打开编辑页看了眼就退出」也落一份空草稿，
 * 下次带 restoreDraft 返回时用空内容覆盖用户新开的内容。
 */
export function buildDraftHasContent(build: PetBuild | null | undefined): boolean {
  if (!build) return false;
  return (
    build.skills.length > 0 ||
    !!build.nature ||
    !!build.bloodline ||
    Object.values(build.ivs ?? {}).some((v) => (v ?? 0) > 0) ||
    build.description.trim() !== ''
  );
}

/** 读取编辑草稿（无草稿 / 解析失败 / 结构不合法 / 无实际内容 → null） */
export function loadBuildDraft(): BuildDraft | null {
  try {
    const raw = localStorage.getItem(BUILD_DRAFT_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as BuildDraft;
    if (!parsed || typeof parsed.sessionKey !== 'string' || !parsed.build || !Array.isArray(parsed.build.skills)) {
      return null;
    }
    // 技能 id 收敛协议 id（与 loadBuilds 同口径；草稿也可能来自 B2 前的旧存档）。
    const build: PetBuild = {
      ...parsed.build,
      skills: parsed.build.skills.map((id) => canonicalSkillGameId(id)).filter((id) => id > 0),
    };
    return buildDraftHasContent(build) ? { ...parsed, build } : null;
  } catch {
    return null;
  }
}

/** 保存编辑草稿（编辑过程持续自动落盘；保存成功由调用方 clearBuildDraft 清除） */
export function saveBuildDraft(draft: BuildDraft): void {
  if (!buildDraftHasContent(draft.build)) {
    // 无实际内容：仅当已存草稿同属本次会话时才清除，避免误清掉另一会话（如另一个配置条目）的草稿
    const existing = loadBuildDraft();
    if (!existing || existing.sessionKey === draft.sessionKey) clearBuildDraft();
    return;
  }
  safeStorage.setItem(BUILD_DRAFT_KEY, JSON.stringify({ ...draft, savedAt: Date.now() }));
}

/** 清除编辑草稿 */
export function clearBuildDraft(): void {
  safeStorage.removeItem(BUILD_DRAFT_KEY);
}
