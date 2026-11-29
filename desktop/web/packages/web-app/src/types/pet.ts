/**
 * 精灵相关类型定义
 *
 * ✅ 符合 L1-002（类型层独立，不含运行时逻辑）
 */

/** 进化链节点（对齐导出契约 `evolution_chain` 数组 / 权威表 pet_evolution_chain） */
export interface PetEvolutionChainNode {
  /** 分支序号（同页多分支时 >1） */
  branch: number;
  /** 分支内顺序（0 起，递增即进化方向） */
  sortOrder: number;
  /** 罗马数字阶标（I/II/III） */
  roman: string;
  /** 该节点形态名 */
  nodeName: string;
  /** 该节点副标题（如「初阶 · 翼 / 水」） */
  nodeSub: string;
  /** 是否本页自身形态（入向条件取此行） */
  isCurrent: boolean;
  /** 是否首领化节点 */
  isLord: boolean;
  /** 是否分支末端 */
  isLast: boolean;
  /** Bwiki 页面链接 */
  bwikiLink: string;
  /** 小头像 URL（Bwiki 原图） */
  avatarUrl: string;
  /** 入向进化等级（已含 "Lv." 前缀；无等级为空串） */
  evolveLevel: string;
  /** 入向进化条件描述（空串 = 无附加条件） */
  evolveCondition: string;
  /** 连接器类型：normal / lord */
  connType: string;
}

/** 精灵形态 */
export interface PetForm {
  pokedexNo: number;
  petName: string;
  formName: string;
  primaryType: string;
  secondaryType: string | null;
  // 种族值
  hp: number;
  attack: number;
  defense: number;
  magicAttack: number;
  magicDefense: number;
  speed: number;
  // 元数据
  evolutionStage: number;
  isPrimaryForm: boolean;
  formType: string;
  traitName: string | null;
  // 手工维护字段
  isUsed: boolean;
  /**
   * 进化链节点列表（2026-09-13 起为唯一权威源，pet_evolution_chain 表）。
   * 原顶层 evolveLevel / evolveCondition 已随导出契约移除，入向条件改从
   * 本数组的 isCurrent 节点读取。
   */
  evolutionChain: PetEvolutionChainNode[];
}

/** 精灵（含技能池） */
export interface Pet {
  form: PetForm;
  skills: SkillBrief[];
  traits: TraitBrief[];
}

/** 技能简要信息 */
export interface SkillBrief {
  id: number;
  name: string;
  type: string;
  power: number;
  energyCost: number;
  category: string;
}

/** 特性简要信息 */
export interface TraitBrief {
  name: string;
  description: string;
}

/** 精灵搜索/筛选参数 */
export interface PetFilter {
  query?: string;
  types?: string[];
  sortBy?: 'pokedex' | 'hp' | 'attack' | 'defense' | 'magicAttack' | 'magicDefense' | 'speed';
  sortOrder?: 'asc' | 'desc';
}