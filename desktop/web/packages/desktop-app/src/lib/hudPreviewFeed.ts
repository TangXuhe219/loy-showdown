/**
 * ADR-223 HUD 自驱预览（**仅 dev 构建**）。
 *
 * 为什么需要：此前预览链路 = 预览页 → 桥 → 浮窗，任一环断（页面被刷新到别的路由、
 * 自动续推定时器被卸载、桥被显示会话闸拦）都表现为「HUD 不出现」，而窗口/数据其实是好的。
 * 走查三次卡在同一个假象上（2026-10-29）。改为**浮窗自驱**：只要 localStorage 置了
 * 开关，浮窗自己每 2s 生成一份合成载荷并直接 setBattleState，不依赖任何页面常驻。
 *
 * 生产构建永不生效：调用方以 `import.meta.env.DEV` 守卫，且本文件的 mock 不含任何真实数据。
 */

export type HudPreviewVariant = 'participate' | 'spectate' | 'edge';

/** localStorage 开关键（预览页写它；清空浮窗删它）。 */
export const HUD_PREVIEW_KEY = 'loyshowdown_desktop_assistant.hudPreviewVariant';

/** 读当前预览档位；null = 未开启预览。 */
export function readHudPreviewVariant(): HudPreviewVariant | null {
  try {
    const v = localStorage.getItem(HUD_PREVIEW_KEY);
    return v === 'participate' || v === 'spectate' || v === 'edge' ? v : null;
  } catch {
    return null;
  }
}

/** 开关预览档位（null = 关闭）。 */
export function writeHudPreviewVariant(v: HudPreviewVariant | null): void {
  try {
    if (v) localStorage.setItem(HUD_PREVIEW_KEY, v);
    else localStorage.removeItem(HUD_PREVIEW_KEY);
  } catch {
    /* ignore */
  }
}

/** 造一份合成战斗态（字段与 BattleStateView 对齐；浮窗解析器有兜底，缺项不炸）。 */
export function buildMockBattleState(variant: HudPreviewVariant): Record<string, unknown> {
  const spectate = variant === 'spectate';
  const edge = variant === 'edge';
  const buffs = edge
    ? Array.from({ length: 9 }, (_, i) => ({
        key: `b${i}`,
        text: ['冻结', '灼烧', '中毒', '麻痹', '睡眠', '混乱', '封印', '寄生', '湿润'][i],
        stacks: i + 1,
      }))
    : [
        { key: 'frozen', text: '冻结', stacks: 2 },
        { key: 'burn', text: '灼烧', stacks: 1 },
      ];
  const skills = edge
    ? []
    : [
        { name: '水泡盾', power: 0, energyCost: 3, type: 'water', element: 'water' },
        { name: '气泡', power: 56, energyCost: 2, type: 'water', element: 'water' },
        { name: '润泽', power: 0, energyCost: 4, type: 'water', element: 'water' },
        { name: '天洪', power: 120, energyCost: 5, type: 'water', element: 'water' },
      ];
  return {
    // OverlayRoot 仅在 IS_DEV 下认这个标记（绕过 F-84 显示会话渲染闸）
    preview: true,
    turn: edge ? null : 7,
    weather: edge ? '' : 'rain',
    phase: 'battle',
    battleLive: true,
    viewMode: spectate ? 'spectate' : 'participate',
    viewModeOverride: null,
    my: {
      name: '春花兔',
      activeName: '春花兔',
      hp: edge ? 0 : 441,
      hpMax: edge ? 0 : 441,
      hpPct: edge ? 62 : 100,
      hpSource: 'engine',
      engineStats: { hp: 441, attack: 150, magic_attack: 180, defense: 120, magic_defense: 130, speed: 175 },
      skills,
      skillsSource: 'protocol',
      aliveCount: edge ? null : 4,
      roster: [
        { name: '春花兔', fainted: false, natureName: '胆小', ivText: '+速 -攻' },
        { name: '水灵', fainted: false },
      ],
      pinnedSkills: [],
      switchPetIndices: [],
      switchPetNames: [],
      resonanceMagicName: null,
      canUseResonance: false,
    },
    enemy: {
      name: '水灵',
      activeName: '水灵',
      hp: 125,
      hpMax: 501,
      hpPct: 25,
      hpSource: 'engine',
      engineStats: { hp: 501, attack: 140, magic_attack: 200, defense: 110, magic_defense: 120, speed: 144 },
      skills,
      skillsSource: edge ? 'engine' : 'protocol',
      aliveCount: 3,
      roster: [{ name: '水灵', fainted: false, form: '常态' }],
      pinnedSkills: [],
      switchPetIndices: [],
      switchPetNames: [],
      resonanceMagicName: null,
      canUseResonance: false,
      belief: spectate
        ? { petName: '水灵', hasBelief: true }
        : {
            petName: '水灵',
            hasBelief: true,
            applied: 1,
            contradictions: 0,
            rejected: 0,
            lastReason: '',
            solutions: 2,
            configs: { natures: [{ increased: '特攻', decreased: '物攻' }], iv_ranges: {} },
            extremes: { min: { attack: 20, speed: 18 }, max: { attack: 26, speed: 24 } },
          },
    },
    staticInfo: {
      buildInferences: spectate ? [] : ['配置推断：内向 +特攻'],
      speedLine: [
        { name: '春花兔', speed: 175, isEnemy: false },
        { name: '水灵', speed: 0, isEnemy: true, speedMin: 144, speedMax: 187 },
      ],
      bestPlay: '',
    },
    supervision: {
      fieldState: {
        turn: edge ? null : 7,
        weather: edge ? 'none' : 'rain',
        sides: [
          { currentIdx: 0, pets: [{ name: '春花兔', fainted: false, buffChips: buffs }] },
          { currentIdx: 0, pets: [{ name: '水灵', fainted: false, buffChips: buffs }] },
        ],
      },
    },
  };
}
