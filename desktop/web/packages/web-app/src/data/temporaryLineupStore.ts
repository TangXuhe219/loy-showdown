/**
 * 临时阵容 Store（Zustand · 对齐 Flutter temp_lineup_provider.dart，图鉴快捷加阵容）
 *
 * 功能定位（对齐 Flutter 用户确认 2026-07-26）：
 * - 临时阵容 = 一组「待加入队伍的精灵形态清单」，配置（性格/IV/血脉/技能）
 *   不在此编辑，统一交给 TeamEditPage 完成。
 * - 去重规则：按家族 familyId 去重；familyId 为空时回退图鉴编号兜底
 *   （比队伍编辑的「同家族冲突」校验更前置，无家族信息的同一只精灵也不可重复加入）。
 * - 容量上限：6（与正式队伍一致）。
 * - 去编辑行为：经 saveScanHandoff 预填 /teams/new 并清空临时阵容（草稿消费语义）。
 *
 * 持久化策略：localStorage（对齐 Flutter SharedPreferences，跨会话保留）。
 * 与 Flutter 的差异：Flutter 恢复需等 petListProvider 就绪后按 formUid 重建
 * PetBuild（异步恢复 + 写操作 await 竞态保护）；Web 直接持久化全量条目 JSON，
 * localStorage 读取同步完成，构造即恢复，无恢复竞态窗口。
 *
 * ✅ 符合 L1-014（状态提升全局容器）、L1-005（UI 经状态容器取数）、L1-008（key 集中管理）
 */
import { create } from 'zustand';
import { petAvatarUrl, type PetFamily, type PetFormEntry } from './petCatalog';

/** 持久化 key（版本化，与 teamStore / petBuildStore 键隔离） */
const STORAGE_KEY = 'loy.temp_lineup.v1';

/** 临时阵容容量上限（与正式队伍 6 槽位一致，对齐 kMaxTempLineupSize） */
export const TEMP_LINEUP_MAX_SIZE = 6;

/** 临时阵容条目（持久化全量字段；头像渲染与去编辑预填所需最小集） */
export interface TempLineupEntry {
  /** 家族 id（pet_forms 家族主键，/pets/:petId 路由用） */
  familyId: number;
  /** 去重键：家族 familyId；空时回退 `dex:{pokedexNo}`（对齐 Flutter 空 familyId 兜底） */
  familyKey: string;
  /** 家族名（头像查找 key 前缀） */
  familyName: string;
  /** 精灵名（加入时形态的 pet_name，面板 title / 去编辑槽位名） */
  petName: string;
  /** 加入时的形态 id（对齐 PetBuild.selectedFormUid 精确指向语义） */
  formId: number;
  /** 形态类型（default / variant / leader；头像查找 key 用） */
  formType: string;
  /** 形态名（可能为空串） */
  formName: string;
  /** Bwiki 头像 URL（可能为空；头像三级回退用） */
  iconUrl: string | null;
}

/** 从图鉴家族 + 形态构造条目（含去重键推导） */
export function tempLineupEntryOf(family: PetFamily, form: PetFormEntry): TempLineupEntry {
  return {
    familyId: family.id,
    familyKey: family.familyId || `dex:${family.id}`,
    familyName: family.name,
    petName: form.petName,
    formId: form.formId,
    formType: form.formType,
    formName: form.formName,
    iconUrl: petAvatarUrl(family.name, form),
  };
}

/** 读取持久化条目（损坏/越界值过滤；读取失败静默回空阵容） */
function loadEntries(): TempLineupEntry[] {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw) as unknown;
    if (!Array.isArray(parsed)) return [];
    return parsed.filter(
      (e): e is TempLineupEntry =>
        !!e && typeof e === 'object' && typeof (e as TempLineupEntry).familyId === 'number',
    );
  } catch {
    return [];
  }
}

/** 持久化条目（写入失败如隐私模式静默忽略；内存态仍可用） */
function persistEntries(entries: TempLineupEntry[]): void {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(entries));
  } catch {
    /* 忽略写入失败 */
  }
}

interface TempLineupState {
  entries: TempLineupEntry[];
  /**
   * 添加精灵到临时阵容（用当前查看的形态）。
   * 返回 true=成功；false=已在阵容（家族重复）/ 已满。
   * 调用方（FAB）在 false 时改走「打开管理面板」路径（对齐 Flutter add 契约）。
   */
  add: (family: PetFamily, form: PetFormEntry) => boolean;
  /** 删除指定槽位（越界索引静默忽略，防御 UI 传错） */
  removeAt: (index: number) => void;
  /** 清空（管理面板「清空」按钮 / 去编辑草稿消费） */
  clear: () => void;
  /** 当前精灵是否已在临时阵容（家族去重，空 familyId 按图鉴编号兜底；同步读） */
  contains: (family: PetFamily) => boolean;
  /** 是否已满（>= TEMP_LINEUP_MAX_SIZE） */
  isFull: () => boolean;
}

export const useTemporaryLineupStore = create<TempLineupState>((set, get) => ({
  entries: loadEntries(),

  add: (family, form) => {
    const { entries } = get();
    if (entries.length >= TEMP_LINEUP_MAX_SIZE) return false;
    const key = family.familyId || `dex:${family.id}`;
    if (entries.some((e) => e.familyKey === key)) return false;
    const next = [...entries, tempLineupEntryOf(family, form)];
    set({ entries: next });
    persistEntries(next);
    return true;
  },

  removeAt: (index) => {
    const { entries } = get();
    if (index < 0 || index >= entries.length) return;
    const next = entries.filter((_, i) => i !== index);
    set({ entries: next });
    persistEntries(next);
  },

  clear: () => {
    if (get().entries.length === 0) return;
    set({ entries: [] });
    persistEntries([]);
  },

  contains: (family) => {
    const key = family.familyId || `dex:${family.id}`;
    return get().entries.some((e) => e.familyKey === key);
  },

  isFull: () => get().entries.length >= TEMP_LINEUP_MAX_SIZE,
}));
