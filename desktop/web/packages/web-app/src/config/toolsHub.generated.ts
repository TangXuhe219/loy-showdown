/**
 * 此文件由 tools/gen_tools_hub_registry.py 自动生成，勿手改；改 packages/tools-hub/registry.json 后重跑生成器。
 *
 * 入口目录单一真相源：packages/tools-hub/registry.json（ADR-386）
 */

export const TOOLS_HUB_IDS = ['pet_dex', 'skill_dex', 'calculator', 'speed_ranking', 'type_chart', 'transmission', 'terms', 'data_hub', 'ai_assistant', 'trait_rating', 'pet_box', 'game_rank'] as const;

export type ToolsHubEntryId = (typeof TOOLS_HUB_IDS)[number];

/** 静态基线顺序（= registry.json 数组顺序） */
export const TOOLS_HUB_DEFAULT_ORDER: readonly ToolsHubEntryId[] = [
  'pet_dex',
  'skill_dex',
  'calculator',
  'speed_ranking',
  'type_chart',
  'transmission',
  'terms',
  'data_hub',
  'ai_assistant',
  'trait_rating',
  'pet_box',
  'game_rank',
];
