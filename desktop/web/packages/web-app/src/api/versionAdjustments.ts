/**
 * 版本调整 API
 *
 * 对齐 Rust battle-server /version-adjustments 端点：
 * - GET /version-adjustments              — 全部精灵版本调整（按 pet_id 分组）
 * - GET /version-adjustments/{pet_id}     — 指定精灵版本调整历史
 *
 * 需登录（protected 路由）。
 * ✅ 符合 L1-005（UI 不直接调用 API）、L1-013（网络 IO 收口 API 层）
 */
import client from './client';

/** 单条版本调整记录 */
export interface VersionAdjustment {
  id: string;
  version: string;
  pet_id: string;
  pet_name: string;
  field: string;
  old_value: string;
  new_value: string;
  reason: string;
  effective_date: string;
  created_at: string;
}

/** 按精灵分组的调整汇总 */
export interface PetAdjustmentSummary {
  pet_id: string;
  pet_name: string;
  latest_version: string;
  adjustments: VersionAdjustment[];
}

/** 判断调整类型：数值变大 = increase，变小 = decrease，文本变化 = change */
function classifyChange(oldVal: string, newVal: string): 'increase' | 'decrease' | 'change' | 'info' {
  const oldNum = parseFloat(oldVal);
  const newNum = parseFloat(newVal);
  if (!isNaN(oldNum) && !isNaN(newNum)) {
    if (newNum > oldNum) return 'increase';
    if (newNum < oldNum) return 'decrease';
    return 'info';
  }
  return oldVal !== newVal ? 'change' : 'info';
}

export const versionAdjustmentsApi = {
  /** 全部精灵版本调整列表 */
  listAll: async (): Promise<PetAdjustmentSummary[]> => {
    const { data } = await client.get('/version-adjustments');
    return (data as PetAdjustmentSummary[]) ?? [];
  },

  /** 指定精灵版本调整历史 */
  listByPet: async (petId: string): Promise<PetAdjustmentSummary> => {
    const { data } = await client.get(`/version-adjustments/${petId}`);
    return data as PetAdjustmentSummary;
  },

  /** 辅助：判断调整类型 */
  classifyChange,
};
