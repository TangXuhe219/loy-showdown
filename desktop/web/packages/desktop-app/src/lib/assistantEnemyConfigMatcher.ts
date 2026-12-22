/**
 * 敌方数据匹配器（8B-4，TS 移植 Android EnemyConfigMatcher.kt，2026-09-10）。
 *
 * 悬浮助手战斗镜像敌方数据来源：优先「阵容广场玩家上传的阵容」自动匹配，不依赖手动补全。
 * 两级匹配（实施规范《悬浮战斗助手_敌方数据匹配》§2）：
 *
 * - **L1 整队匹配**：按敌方全部 formUid 调 `POST /formation-templates/match`，
 *   取 usage_count 最高的模板，整队套用 `team_snapshot.members[]` 配置；
 *   模板缺失的精灵降级 L2。
 * - **L2 单精灵匹配**：调 `POST /formation-templates/match-pet-config`，
 *   按 pet_form_uid 聚合广场近期（30 天）最高频配置，取 top1。
 * - **兜底（G5）**：L1/L2 全失败或空结果的精灵，按 wiki 培养参考「常见配置」预填
 *   （PVP 携带率序 top-4 技能 + 众数性格 + 天分 top-3，2026-10-14 用户口径升级，
 *   对齐 Android G5），来源标记 fallback——消费端从此带技能演算，不再裸种族值直传。
 *
 * 桌面差异（如实记录）：识别侧无 PetForm.id，formUid 走图鉴目录 PetFormEntry.formUid
 * （导出脚本产物，对齐 Flutter pet_forms.form_uid 稳定键）；识别名仅命中显示名时可得
 * formUid，识别缺失按空结果降级，不影响本地识别。
 * 匹配结果当前消费面 = 扫描页战场卡展示 + 浮窗镜像 JSON 透传（enemy_configs）；
 * 引擎级消费（桌面镜像无扫描侧 wasm 会话）不在本批能力内，挂账。
 * 2026-12-23 ADR-514 P1 已开：L1/L2 产物经 battleSeedEnemyBelief 进 belief seed
 * （assistantAutoPoller 接线）。
 * G5 兜底数据源（2026-10-14 接通）：wiki 培养参考快照（training_reference.json）
 * 「携带率高的几项」按用户口径替代旧「预填恒空」占位（快照缺失回落旧行为）。
 *
 * 依赖网关可达 + 登录态（match 接口 requireAuth）；不可用/失败静默降级空 Map。
 */
import axios from 'axios';
import type { AxiosInstance } from 'axios';
import { getAccessToken } from '@web/stores/authStore';
import {
  PACK_FAMILY_ID,
  matchFormation,
} from '@web/api/formationTemplates';
import { loadTrainingReferenceCached, wikiCommonBuild } from '@web/data/trainingReference';
import type { PetFormEntry } from '@web/data/petCatalog';

/** G5 wiki 常见配装兜底（2026-10-14 用户口径：携带率高的几项兜底 > 旧空技能/威力序兜底，
 *  对齐 Android G5 · ADR-093 四批）：技能 = PVP 携带率序 top-4 + 性格众数 + 天分 top-3
 *  （各 60，引擎维键）。数据缺失 / 形态无 PVP 样本 → null（调用方维持旧空兜底）。 */
export interface WikiFallbackBuild {
  skillNames: string[];
  natureName: string | null;
  ivValues: Record<string, number> | null;
}

export async function wikiFallbackForForm(form: PetFormEntry): Promise<WikiFallbackBuild | null> {
  const data = await loadTrainingReferenceCached().catch(() => null);
  const build = wikiCommonBuild(data, form);
  if (!build) return null;
  const ivValues = build.talentStats.length > 0
    ? {
        hp: 0, attack: 0, magic_attack: 0, defense: 0, magic_defense: 0, speed: 0,
        ...Object.fromEntries(build.talentStats.map((k) => [k, 60])),
      }
    : null;
  return {
    skillNames: build.skills.slice(0, 4).map((s) => s.name),
    natureName: build.natureName || null,
    ivValues,
  };
}

/** 单敌方精灵配置（消费端形状；对齐 Android EnemyPetConfig 语义子集）。 */
export interface EnemyPetConfig {
  /** 精灵显示名。 */
  name: string;
  /** 形态标识（Web 本地稳定 uid，可能与服务端模板 uid 不一致）。 */
  formUid: string | null;
  /** 性格名（未知为 null）。 */
  natureName: string | null;
  /** 技能名列表（L1 取快照成员；L2/G5 取高频/常见池）。 */
  skillNames: string[];
  /** 个体加点（六键增强值；未知为 null）。 */
  ivValues: Record<string, number> | null;
  /** 配置来源（l1_team / l2_pet / cache=本地广场缓存兜底 / fallback=图鉴技能池）。
   *  批2（2026-09-22 用户口径）：L1/L2 网络不可达时优先回放本地广场缓存
   *  （启动预热 + 命中写通，见下方 plazaCache 段），缓存也没有才落 G5 图鉴兜底。 */
  source: 'l1_team' | 'l2_pet' | 'cache' | 'fallback';
  /** 聚合样本数（L1 为模板 usage_count，L2 为广场聚合计数）。 */
  sampleCount: number;
}

/** L2 响应记录（服务端 MatchPetConfigRecord 契约子集）。 */
interface PetConfigRecord {
  nature_name: string;
  iv_values: Record<string, number> | null;
  skill_names: string[];
  sample_count: number;
}

/**
 * 独立实例：不注册全局 401 刷新拦截器（鉴权失败静默降级，不跳登录页）。
 * 惰性创建——offlineApiGate 以 axios.defaults.adapter 全局补丁实现桌面 URL 重写，
 * 实例创建时快照 adapter；顶层建实例有模块求值顺序风险，首调时创建必已打补丁。
 */
let client: AxiosInstance | null = null;
function ensureClient(): AxiosInstance {
  if (!client) {
    client = axios.create({
      baseURL: '/api',
      timeout: 15000,
      headers: { 'Content-Type': 'application/json' },
    });
  }
  return client;
}

/** L2 单精灵最高频配置聚合（服务端 match-pet-config；Web API 层无既有封装，此处收口）。 */
async function matchPetConfig(petFormUid: string): Promise<PetConfigRecord[]> {
  const token = getAccessToken();
  // 2026-10-13 修双前缀：ensureClient() baseURL 已是 /api，此处再写 /api/... ⇒
  // 实机 fullPath=/api/api/formation-templates/match-pet-config 恒失败（首发配置
  // 匹配 6 槽全数落空、新增阵容带不进配置的根因之一）；与同文件其他调用同口径。
  const res = await ensureClient().post<{ configs: PetConfigRecord[] }>(
    '/formation-templates/match-pet-config',
    { pet_form_uid: petFormUid, pack_family_id: PACK_FAMILY_ID },
    { headers: token ? { Authorization: `Bearer ${token}` } : {} },
  );
  return res.data?.configs ?? [];
}

/** 敌方匹配入参（index 对齐敌方槽位；name 非空才参与匹配）。 */
export interface EnemyMatchPet {
  index: number;
  name: string;
  /** 形态反查产物（form 级反查透传；空则该精灵不参与 L1/L2）。 */
  formUid: string | null;
  /** G5 预填技能池（wiki PVP 携带率序 top-4；数据缺失空数组维持旧行为）。 */
  fallbackSkills: string[];
  /** G5 预填性格（wiki 众数；缺省 null）。 */
  fallbackNature?: string | null;
  /** G5 预填个体加点（wiki 天分 top-3 各 60，引擎维键；缺省 null）。 */
  fallbackIvs?: Record<string, number> | null;
}

// ── 批2 · 本地广场缓存（2026-09-22 用户口径）───────────────────────────────
// 「本地缓存最近广场匹配结果为主 + 开启 loyshowdown 主应用就缓存最新的阵容广场数据」：
// ① L1/L2 命中写通保鲜（ADR-251 D9 后不再从 popular 预热——该端点已脱敏，只剩展示字段）；
// ② 网络不可达时按 formUid 回放缓存（source:'cache'），缓存没有才 G5 图鉴兜底。
// 存储 = localStorage（应用生命周期内有效；形态条目 ≤400）。

/** 缓存条目（按 formUid 归一；L1 模板成员与 L2 top1 同构写入）。 */
interface PlazaCacheEntry {
  nature: string | null;
  skills: string[];
  iv: Record<string, number> | null;
  sampleCount: number;
  source: 'l1_team' | 'l2_pet';
}

interface PlazaCache {
  warmedAt: number;
  byFormUid: Record<string, PlazaCacheEntry>;
}

const PLAZA_CACHE_KEY = 'loyshowdown_desktop_assistant.plazaCache.v1';
/** 缓存条目上限：防 localStorage 膨胀；超出按 sampleCount 保留前 N。 */
const PLAZA_CACHE_MAX_ENTRIES = 400;

function loadPlazaCache(): PlazaCache {
  try {
    const raw = typeof localStorage !== 'undefined' ? localStorage.getItem(PLAZA_CACHE_KEY) : null;
    if (!raw) return { warmedAt: 0, byFormUid: {} };
    const parsed = JSON.parse(raw) as PlazaCache;
    if (!parsed || typeof parsed !== 'object' || typeof parsed.byFormUid !== 'object' || parsed.byFormUid === null) {
      return { warmedAt: 0, byFormUid: {} };
    }
    return {
      warmedAt: typeof parsed.warmedAt === 'number' ? parsed.warmedAt : 0,
      byFormUid: parsed.byFormUid,
    };
  } catch {
    return { warmedAt: 0, byFormUid: {} };
  }
}

function savePlazaCache(cache: PlazaCache): void {
  try {
    if (typeof localStorage === 'undefined') return;
    const entries = Object.entries(cache.byFormUid);
    if (entries.length > PLAZA_CACHE_MAX_ENTRIES) {
      entries.sort((a, b) => b[1].sampleCount - a[1].sampleCount);
      cache.byFormUid = Object.fromEntries(entries.slice(0, PLAZA_CACHE_MAX_ENTRIES));
    }
    localStorage.setItem(PLAZA_CACHE_KEY, JSON.stringify(cache));
  } catch {
    /* 存储失败静默：缓存是增强项，不影响匹配主链 */
  }
}

/** 归并一批配置进缓存并落盘（同 formUid 取 sampleCount 更高者；命中写通用）。 */
function writePlazaCacheItems(items: Array<{ formUid: string; entry: PlazaCacheEntry }>): void {
  const cache = loadPlazaCache();
  for (const { formUid, entry } of items) {
    const prev = cache.byFormUid[formUid];
    if (!prev || entry.sampleCount >= prev.sampleCount) cache.byFormUid[formUid] = entry;
  }
  savePlazaCache(cache);
}

/**
 * 匹配敌方配置（槽位 index → 配置；与敌方列表索引对齐）。
 *
 * L1/L2 均需网关与登录态；失败/不可达静默降级——仅 G5 兜底可用（纯本地）。
 */
export async function matchEnemyConfigs(
  pets: EnemyMatchPet[],
): Promise<Map<number, EnemyPetConfig>> {
  const matched = new Map<number, EnemyPetConfig>();
  const candidates = pets.filter((p) => p.name && p.formUid);
  if (candidates.length === 0) {
    pets.filter((p) => p.name).forEach((p) => matched.set(p.index, fallbackConfig(p)));
    return matched;
  }

  // ── L1 组成级聚合（一次请求；ADR-251 D9：服务端只回 forms[]，无单条队伍快照） ──
  let l1Forms: Map<string, { natureName: string | null; skillNames: string[]; iv: Record<string, number> | null; sampleCount: number }> | null = null;
  try {
    const res = await matchFormation(candidates.map((p) => p.formUid as string));
    if (res && Array.isArray(res.forms) && res.forms.length > 0) {
      l1Forms = new Map(
        res.forms.map((f) => [
          f.form_uid,
          {
            natureName: f.nature_name || null,
            skillNames: f.skill_names ?? [],
            iv: f.iv_values ?? null,
            sampleCount: f.sample_count ?? 0,
          },
        ]),
      );
    }
  } catch {
    /* 网络失败 → L2/G5 兜底 */
  }
  if (l1Forms) {
    for (const p of candidates) {
      const m = l1Forms.get(p.formUid as string);
      if (m) {
        matched.set(p.index, {
          name: p.name,
          formUid: p.formUid,
          natureName: m.natureName,
          skillNames: m.skillNames,
          ivValues: m.iv,
          source: 'l1_team',
          sampleCount: m.sampleCount,
        });
      }
    }
    // 批2 命中写通：L1 结果归一进本地缓存（离线兜底数据源；sampleCount=该形态聚合样本数）。
    writePlazaCacheItems(
      [...l1Forms.entries()].map(([formUid, m]) => ({
        formUid,
        entry: { nature: m.natureName, skills: m.skillNames, iv: m.iv, sampleCount: m.sampleCount, source: 'l1_team' },
      })),
    );
  }

  // ── L2 单精灵匹配（串行小并发；单精灵失败不影响其他） ──
  const remaining = candidates.filter((p) => !matched.has(p.index));
  await Promise.all(
    remaining.map(async (p) => {
      try {
        const configs = await matchPetConfig(p.formUid as string);
        const top = configs[0];
        if (top) {
          matched.set(p.index, {
            name: p.name,
            formUid: p.formUid,
            natureName: top.nature_name || null,
            skillNames: top.skill_names ?? [],
            ivValues: top.iv_values ?? null,
            source: 'l2_pet',
            sampleCount: top.sample_count ?? 0,
          });
          // 批2 命中写通（同上）。
          writePlazaCacheItems([
            {
              formUid: p.formUid as string,
              entry: {
                nature: top.nature_name || null,
                skills: top.skill_names ?? [],
                iv: top.iv_values ?? null,
                sampleCount: top.sample_count ?? 0,
                source: 'l2_pet',
              },
            },
          ]);
        }
      } catch {
        /* 该精灵 L2 失败 → G5 兜底 */
      }
    }),
  );

  // ── 批2 本地广场缓存兜底（用户口径「缓存为主」）：网络不可达/空结果时回放最近缓存 ──
  {
    const cache = loadPlazaCache();
    for (const p of pets) {
      if (!p.name || matched.has(p.index) || !p.formUid) continue;
      const hit = cache.byFormUid[p.formUid];
      if (hit && hit.skills.length > 0) {
        matched.set(p.index, {
          name: p.name,
          formUid: p.formUid,
          natureName: hit.nature,
          skillNames: hit.skills,
          ivValues: hit.iv,
          source: 'cache',
          sampleCount: hit.sampleCount,
        });
      }
    }
  }

  // ── G5 兜底：全失败或空结果的精灵按常见配置预填（技能池前 4） ──
  for (const p of pets) {
    if (!p.name || matched.has(p.index)) continue;
    matched.set(p.index, fallbackConfig(p));
  }
  return matched;
}

/** G5 兜底配置：wiki 常见配装（携带率序 top-4 技能 + 众数性格 + 天分 top-3，2026-10-14
 *  用户口径升级；数据缺失时字段回落 null/[]，对齐 Android G5 · ADR-093 四批）。 */
function fallbackConfig(p: EnemyMatchPet): EnemyPetConfig {
  return {
    name: p.name,
    formUid: p.formUid,
    natureName: p.fallbackNature ?? null,
    skillNames: p.fallbackSkills.slice(0, 4),
    ivValues: p.fallbackIvs ?? null,
    source: 'fallback',
    sampleCount: 0,
  };
}

/**
 * 组装 EnemyMatchPet 入参（formUid 由调用方经图鉴目录反查提供——PetFormEntry.formUid
 * 即与 Flutter pet_forms.form_uid 对齐的稳定键；缺形态数据返回 null 不参与 L1/L2；
 * fallbackNature/fallbackIvs 为 wiki 常见配装兜底可选字段，2026-10-14 接入）。
 */
export async function buildEnemyMatchPets(
  names: Array<string | null>,
  resolveForm: (name: string) => Promise<{
    formUid: string | null;
    fallbackSkills: string[];
    fallbackNature?: string | null;
    fallbackIvs?: Record<string, number> | null;
  } | null>,
): Promise<EnemyMatchPet[]> {
  return Promise.all(
    names.map(async (name, index) => {
      if (!name) return { index, name: '', formUid: null, fallbackSkills: [] };
      const form = await resolveForm(name);
      if (!form) return { index, name, formUid: null, fallbackSkills: [] };
      return {
        index,
        name,
        formUid: form.formUid,
        fallbackSkills: form.fallbackSkills,
        fallbackNature: form.fallbackNature ?? null,
        fallbackIvs: form.fallbackIvs ?? null,
      };
    }),
  );
}
