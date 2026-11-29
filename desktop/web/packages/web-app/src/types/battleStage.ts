/**
 * 对战舞台纯展示契约（`StageSide` / `StagePet`）。
 *
 * 从 `components/battle/BattleStage.tsx` 抽出为中立类型模块（2026-10-18，ADR-143）：
 * 回放数据层（`data/replayStore.ts`）需要引用同一契约，但数据层不得反向依赖 UI 组件。
 * `BattleStage` 仍 re-export 这两个类型，既有调用方零改动。
 */

/** 对战精灵（跨页面契约：WS `WsPet` / WASM `BattlePetView` 各自适配到本形状） */
export interface StagePet {
  id: string;
  name: string;
  types: string[];
  hp: number;
  maxHp: number;
  energy: number;
  energyCap: number | null;
  fainted: boolean;
  traitName?: string | null;
  bloodlineType?: string | null;
  bloodlineElement?: string | null;
  statusEffects?: Array<{ status_type: string; stacks: number }>;
  statBuffs?: Array<{ label: string; stacks: number; kind: string; display?: string }>;
}

/** 单方（信息栏 + 场地侧数据） */
export interface StageSide {
  playerName: string;
  pets: StagePet[];
  /** 当前出战索引（-1 = 无） */
  currentIndex: number;
  posMark?: { type: string; stacks: number } | null;
  negMark?: { type: string; stacks: number } | null;
  devotions?: Record<string, number>;
  resonanceLeft?: number;
  resonanceCooldown?: number;
}
