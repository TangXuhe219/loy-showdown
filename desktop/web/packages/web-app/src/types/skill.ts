/**
 * 技能相关类型定义
 *
 * ✅ 符合 L1-002（类型层独立，不含运行时逻辑）
 */

/** 技能 */
export interface Skill {
  id: number;
  name: string;
  type: string;
  power: number;
  energyCost: number;
  category: string;
  // 扩展字段
  maxHits: number;
  priority: number;
  transmission: number;
  isCommon: boolean;
  isCharge: boolean;
  isInterrupt: boolean;
  isCombo: boolean;
  hasBurst: boolean;
  hasEffects: boolean;
  counterType: string | null;
  qiaoBianScope: string | null;
  // 描述
  description: string;
}

/** 技能筛选参数 */
export interface SkillFilter {
  query?: string;
  types?: string[];
  categories?: string[];
  sortBy?: 'power' | 'energyCost' | 'name';
  sortOrder?: 'asc' | 'desc';
  minPower?: number;
  maxPower?: number;
}