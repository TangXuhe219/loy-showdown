/**
 * 精灵盒子云端中转 API（ADR-295）。
 *
 * 定位：**可选中转**——本地采集快照始终可用；云端只解决「在 A 端采集、在 B 端查看」。
 * 契约 = `PetBoxSnapshot v1`（Rust Core `protocol_wire::pet_box` 单点产出，三端同一份）。
 *
 * 服务端行为（`core/battle-server/src/routes/pet_box.rs`）：
 * - `PUT /pet-box/snapshot` 整份追加；同 `content_hash` 幂等；
 * - 读取只返回最新 `complete`；更新的 `partial` 以 `has_newer_draft` 提示，不顶掉 current；
 * - 每个 (账号, 游戏角色) 保留最近 3 份 complete（服务端裁剪，客户端不重试删除）。
 *
 * ✅ 符合 L1-013（前端不直连数据库）、L1-019（空/缺失如实返回，不用空数组冒充）
 */
import client from './client';

export type PetBoxCompleteness = 'complete' | 'partial';

export interface PetBoxStat {
  key: 'hp' | 'attack' | 'special_attack' | 'defense' | 'special_defense' | 'speed';
  base: number | null;
  talent: number | null;
  calc: number | null;
  bonus: number | null;
  talent_add: number | null;
}

export interface PetBoxSkill {
  slot: number;
  skill_id: number;
  name: string | null;
}

export interface PetBoxPosition {
  box: number;
  slot: number;
  row: number;
  column: number;
}

export interface PetBoxPet {
  gid: string;
  conf_id: number;
  /** 本地形态 id（小头像按 (family, formId) 取图；null = 退回默认形态）。 */
  form_id: number | null;
  base_conf_id: number | null;
  name: string;
  name_source: 'dex' | 'frame';
  form_name: string | null;
  nickname: string;
  level: number;
  /** 1 公 / 2 母 / 0 未判定。 */
  gender: number;
  nature_id: number | null;
  nature_name: string | null;
  blood_id: number | null;
  blood_name: string | null;
  trait_id: number | null;
  trait_name: string | null;
  speciality_id: number | null;
  height_cm: number | null;
  height_pct: number | null;
  weight_g: number | null;
  weight_pct: number | null;
  voice: number | null;
  size_medal: string | null;
  voice_medal: string | null;
  mutation: number | null;
  is_shiny: boolean;
  is_colorful: boolean;
  obtained_at: number | null;
  skills: PetBoxSkill[];
  stats: PetBoxStat[];
  position: PetBoxPosition | null;
}

export interface PetBoxSlot {
  box: number;
  slots: Array<string | null>;
}

/** 背包编队（ADR-295 §二·十一；成员顺序 = 协议位次 1..=6）。 */
export interface PetBoxBagTeam {
  index: number;
  members: string[];
  /** 队伍块协议标记（语义未定，原样透传）。 */
  marker: number | null;
}

export interface PetBoxBag {
  /** 当前上阵队伍（协议 f17.f1 原样，0 基假设——旁证 = 0x132c 出战名单）。 */
  active_team_index: number | null;
  teams: PetBoxBagTeam[];
  /** 盒外 ∧ 不在任何队伍的精灵。 */
  unassigned: string[];
}

export interface PetBoxSnapshot {
  schema_version: number;
  captured_at: string;
  source: { platform: string; app_version: string; parser_rev: string };
  game: {
    uid: string | null;
    account: string | null;
    name: string | null;
    uid_source: string | null;
  };
  completeness: {
    status: PetBoxCompleteness;
    pets: number;
    boxes: number;
    placed: number;
    unplaced: number;
    /** 槽位引用了本次未采到的精灵的数量（`missing` 含 `slot_refs` 时有意义）。 */
    slot_refs_missing: number;
    missing: string[];
  };
  field_table: { rev: string };
  content_hash: string;
  pets: PetBoxPet[];
  boxes: PetBoxSlot[];
  /** 背包编队（仅 `0x0102` 采到后非空；旧快照/未采到 = null）。 */
  bag: PetBoxBag | null;
}

export interface PetBoxAccountMeta {
  id: number;
  game_uid: string;
  captured_at: string;
  content_hash: string;
  schema_version: number;
  completeness: PetBoxCompleteness;
  pet_count: number;
  box_count: number;
  created_at: string;
  has_complete?: boolean;
}

export interface PetBoxCloudSnapshot extends PetBoxAccountMeta {
  doc: PetBoxSnapshot | null;
}

/** 解析字符串快照（Tauri 命令 / 本地文件返回的都是 JSON 文本）；坏数据一律 `null`。 */
export function parsePetBoxSnapshot(raw: string | null | undefined): PetBoxSnapshot | null {
  if (!raw) return null;
  try {
    const parsed = JSON.parse(raw) as PetBoxSnapshot;
    if (parsed?.schema_version !== 1 || !Array.isArray(parsed.pets)) return null;
    return parsed;
  } catch {
    return null;
  }
}

export const petBoxApi = {
  /** 账号下每个游戏角色的最新状态（Web 端不知道 uid 时的入口）。 */
  async listAccounts(): Promise<PetBoxAccountMeta[]> {
    const { data } = await client.get<{ accounts?: PetBoxAccountMeta[] }>('/pet-box/accounts');
    return Array.isArray(data?.accounts) ? data.accounts : [];
  },

  /** 指定游戏角色的最新 complete 快照 + 是否有更新的草稿。 */
  async getSnapshot(
    gameUid: string,
  ): Promise<{ snapshot: PetBoxCloudSnapshot | null; hasNewerDraft: boolean; versions: PetBoxAccountMeta[] }> {
    const { data } = await client.get<{
      snapshot?: PetBoxCloudSnapshot | null;
      has_newer_draft?: boolean;
      versions?: PetBoxAccountMeta[];
    }>('/pet-box/snapshot', { params: { game_uid: gameUid } });
    return {
      snapshot: data?.snapshot ?? null,
      hasNewerDraft: Boolean(data?.has_newer_draft),
      versions: Array.isArray(data?.versions) ? data.versions : [],
    };
  },

  /** 上传一份整份快照（服务端自行统计计数与裁剪版本）。 */
  async upload(doc: PetBoxSnapshot): Promise<{ pruned: number }> {
    const { data } = await client.put<{ pruned?: number }>('/pet-box/snapshot', { doc });
    return { pruned: Number(data?.pruned ?? 0) };
  },

  /** 清空该角色的云端快照（本地不受影响）。 */
  async remove(gameUid: string): Promise<number> {
    const { data } = await client.delete<{ deleted?: number }>('/pet-box/snapshot', {
      params: { game_uid: gameUid },
    });
    return Number(data?.deleted ?? 0);
  },
};
