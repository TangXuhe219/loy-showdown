/**
 * 精灵盒子数据装载与盒子→图鉴映射（数据层，无 React 依赖，ADR-295 / ADR-301）。
 *
 * 两块职责：
 * 1. **快照来源解析**（`resolvePetBoxSnapshot`）：live → saved → cloud 优先级，任一命中即停、
 *    不混用——从 `PetBoxPage.load()` 抽出（2026-11-07），供盒子页与「从盒子选择」弹层共用
 *    （L2-011 单点）；页面保留落盘 / 静默刷新 / 账号切换等 UI 侧行为。
 * 2. **盒子条目 → 图鉴形态映射**（`resolveBoxPetTarget`）：优先 `base_conf_id`（协议 f15
 *    物种锚，与 pets.json `game_base_conf_id` 同 id 空间——盒子 126 只 f3 名字为空的补名
 *    正是同一锚点，比按名匹配稳），失败回退「名字 + 本地形态 id」（PetBoxPage 旧口径）。
 *
 * 纪律：
 * - 展示/映射字段一律来自 Rust Core 产出的 `PetBoxSnapshot v1`，前端不自造口径（L1-003/L1-016）；
 * - 映射失败如实返回 null，由调用方显式呈现「图鉴缺失」，禁止按名模糊猜测（L1-019）。
 *
 * ✅ 符合 L1-003（纯数据层可单测，L2-004）、L1-013（IO 经既有 API/桥）、L1-016（单点装载）、L1-019
 */
import {
  petBoxApi,
  type PetBoxAccountMeta,
  type PetBoxPet,
  type PetBoxSnapshot,
} from '../api/petBox';
import {
  BoxAgentError,
  boxClient,
  loadBoxConfig,
  type BoxAgentConfig,
  type BoxClient,
} from '../api/boxAgent';
import { fetchLivePetBox, loadSavedPetBox } from '../core/petBoxLive';
import {
  buildGameConfIdIndex,
  familyFormById,
  type PetFamily,
  type PetFormEntry,
} from './petCatalog';

/**
 * 来源四档（ADR-426 D6）：
 * - live  本机实时累积器（Windows 壳 / Android 自采）；
 * - saved 本机最近一次落盘；
 * - cloud 云端中转；
 * - box   局域网盒子（Agent 只读面，ADR-226/426）。
 */
export type PetBoxSourceKind = 'live' | 'saved' | 'cloud' | 'box';

/** 来源解析结果（快照 + 来源徽标所需的最小信息） */
export interface ResolvedPetBox {
  snapshot: PetBoxSnapshot | null;
  source: PetBoxSourceKind | null;
  /** 云端账号清单（本地命中时也返回，供调用方提供「切云端」入口） */
  cloudAccounts: PetBoxAccountMeta[];
  /** 实际消费的云端账号 uid（本地命中时 null） */
  resolvedGameUid: string | null;
  /** 云端存在更新的 partial 草稿（只对 cloud 来源有意义） */
  hasNewerDraft: boolean;
}

/**
 * 盒子快照来源解析（live → saved → cloud，与 PetBoxPage 口径一致）。
 *
 * 异常语义与页面原实现相同：任一步失败向上抛出，由调用方决定降级呈现
 * （页面置空态；选择弹层置空态 + 原因文案）。
 */
export async function resolvePetBoxSnapshot(opts: {
  /** 显式跳过本地两源、直取云端（跨设备场景手动切换） */
  forceCloud?: boolean;
  /** 优先消费的云端游戏角色 uid（不命中则取账号列表第一个） */
  preferGameUid?: string;
  /** 是否已登录（未登录跳过云端步） */
  hasAccount: boolean;
  /** 显式切到盒子（ADR-426）；优先级高于本地两源与云端 */
  forceBox?: boolean;
  /** 盒子内优先消费的游戏角色 uid（不命中则取摘要列表第一个） */
  boxUid?: string;
  /** 盒子连接（缺省读本机保存；未连接 ⇒ 抛 box_not_configured） */
  boxConfig?: BoxAgentConfig | null;
  /** 注入客户端（单测用） */
  client?: BoxClient;
}): Promise<ResolvedPetBox> {
  const cloudAccounts: PetBoxAccountMeta[] = [];
  if (opts.forceBox) {
    const config = opts.boxConfig ?? loadBoxConfig();
    if (!config) {
      throw new BoxAgentError('box_not_configured', '尚未连接盒子');
    }
    const client = opts.client ?? boxClient;
    const summaries = await client.summaries(config);
    const target = summaries.find((row) => row.uid === opts.boxUid) ?? summaries[0];
    if (!target) {
      // 连上了但盒子里没有账号：内容为空 ≠ 没连上（页面据此出「先开一次盒子」提示）。
      return {
        snapshot: null,
        source: 'box',
        cloudAccounts,
        resolvedGameUid: null,
        hasNewerDraft: false,
      };
    }
    const snapshot = await client.snapshot(config, target.uid);
    return {
      snapshot,
      source: 'box',
      cloudAccounts,
      resolvedGameUid: target.uid,
      hasNewerDraft: false,
    };
  }
  if (!opts.forceCloud) {
    const live = await fetchLivePetBox();
    if (live && live.pets.length > 0) {
      return { snapshot: live, source: 'live', cloudAccounts, resolvedGameUid: null, hasNewerDraft: false };
    }
    const saved = await loadSavedPetBox();
    if (saved && saved.pets.length > 0) {
      return { snapshot: saved, source: 'saved', cloudAccounts, resolvedGameUid: null, hasNewerDraft: false };
    }
  }
  if (opts.hasAccount) {
    const accounts = await petBoxApi.listAccounts();
    cloudAccounts.push(...accounts);
    const target = accounts.find((row) => row.game_uid === opts.preferGameUid) ?? accounts[0];
    if (target) {
      const cloud = await petBoxApi.getSnapshot(target.game_uid);
      if (cloud.snapshot?.doc) {
        return {
          snapshot: cloud.snapshot.doc,
          source: 'cloud',
          cloudAccounts,
          resolvedGameUid: target.game_uid,
          hasNewerDraft: cloud.hasNewerDraft,
        };
      }
    }
  }
  return { snapshot: null, source: null, cloudAccounts, resolvedGameUid: null, hasNewerDraft: false };
}

/** 盒子条目 → 图鉴 (家族, 形态) 映射结果 */
export interface BoxPetTarget {
  family: PetFamily;
  form: PetFormEntry;
}

/**
 * 盒子条目 → 图鉴 (家族, 形态)。
 *
 * ① `base_conf_id` 精确锚（f15；`confIndex` 可传入预建索引避免列表逐条全扫）；
 * ② 名字 + 本地形态 id 兜底（PetBoxPage 旧口径：`familyByName.get(pet.name)` +
 *    `familyFormById`；f3 名字为空的条目自然走不到这步）。
 * 两步都未命中返回 null——调用方必须显式呈现「图鉴缺失」，禁止继续猜测（L1-019）。
 */
export function resolveBoxPetTarget(
  families: PetFamily[],
  pet: PetBoxPet,
  confIndex?: Map<number, { family: PetFamily; form: PetFormEntry }>,
): BoxPetTarget | null {
  const index = confIndex ?? buildGameConfIdIndex(families);
  if (pet.base_conf_id != null) {
    const hit = index.get(pet.base_conf_id);
    if (hit) return hit;
  }
  if (pet.name) {
    const family = families.find((f) => f.name === pet.name);
    if (family) {
      return { family, form: familyFormById(family, pet.form_id) };
    }
  }
  return null;
}
