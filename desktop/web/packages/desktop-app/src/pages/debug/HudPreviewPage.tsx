// @theme-fixed: 调试/标定页高对比标注色，非用户主题面（不随主题切换）
/**
 * ADR-223 H-P0/H-P1 · 战场 HUD 合成态预览（**仅开发构建**，生产包被 `IS_DEV` 条件 lazy
 * + DCE 剔除，不随发布版分发）。
 *
 * 用途：在不开游戏、不开 npcap 的前提下，把浮窗 HUD 的纯版式问题一次看完——
 * 三块位置、buff chip 换行、技能池空态、局势条是否压内容、两档切换、观战换轨标签。
 * 真机走查（`docs/reviews/实机走查_ADR223_HUD_20261029.md`）只需再验「数据对不对」。
 *
 * 数据形态 = 浮窗真实载荷 `BattleStateView` 的最小可用子集（字段名与
 * `assistantOverlayBridge` 推送链一致）；`viewMode` 切 `spectate` 即验观战换轨。
 */
import { useCallback, useEffect, useState } from 'react';
import { invoke } from '@tauri-apps/api/core';
import { hideBattleOverlay, pushBattleState } from '../../lib/assistantOverlayBridge';
import { writePanelForm } from '../../lib/assistantPanelForm';
import { buildMockBattleState, writeHudPreviewVariant, type HudPreviewVariant } from '../../lib/hudPreviewFeed';
import { BattleHud } from '../../overlay/BattleHud';
import type { BattleStateView } from '../../overlay/OverlayRoot';

type Variant = 'participate' | 'spectate' | 'edge';

/** 造一份合成战斗态（字段与 BattleStateView 对齐；缺失项由浮窗 parseBattleState 兜底）。 */
function buildMock(variant: Variant): string {
  const spectate = variant === 'spectate';
  const edge = variant === 'edge';
  const buffs = edge
    ? Array.from({ length: 9 }, (_, i) => ({ key: `b${i}`, text: ['冻结', '灼烧', '中毒', '麻痹', '睡眠', '混乱', '封印', '寄生', '湿润'][i], stacks: i + 1 }))
    : [
        { key: 'frozen', text: '冻结', stacks: 2 },
        { key: 'burn', text: '灼烧', stacks: 1 },
      ];
  const skills = edge
    ? [] // 空态：验「待协议 / —」占位
    : [
        { name: '水泡盾', power: 0, energyCost: 3, type: 'water', element: 'water' },
        { name: '气泡', power: 56, energyCost: 2, type: 'water', element: 'water' },
        { name: '润泽', power: 0, energyCost: 4, type: 'water', element: 'water' },
        { name: '天洪', power: 120, energyCost: 5, type: 'water', element: 'water' },
      ];
  const payload = {
    // dev 预览旁路标记（OverlayRoot 仅在 IS_DEV 下认它，绕过 F-84 显示会话渲染闸）
    preview: true,
    turn: edge ? null : 7,
    weather: edge ? '' : '雨',
    phase: 'battle',
    viewMode: spectate ? 'spectate' : 'participate',
    viewModeOverride: null,
    my: {
      name: '春花兔',
      hp: edge ? 0 : 441,
      hpMax: edge ? 0 : 441, // 0 + hpPct：验「hpMax 未知只显百分比」分支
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
        ? { petName: '水灵', hasBelief: true } // 观战态应隐藏该区
        : { petName: '水灵', hasBelief: true, configSummary: '内向 +特攻', natureCandidates: [{ name: '内向' }] },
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
        weather: edge ? '' : '雨',
        sides: [
          { currentIdx: 0, pets: [{ name: '春花兔', fainted: false, buffChips: buffs }] },
          { currentIdx: 0, pets: [{ name: '水灵', fainted: false, buffChips: buffs }] },
        ],
      },
    },
  };
  return JSON.stringify(payload);
}

export default function HudPreviewPage() {
  const [note, setNote] = useState('尚未推送');
  /** 当前推送的档位（自动续推用）。 */
  const [variant, setVariant] = useState<Variant>('participate');
  /** 自动续推开关（缺省开）：每 2s 重推一次，窗口被藏/被切档都能自动拉回。 */
  const [autoPush, setAutoPush] = useState(true);
  const send = useCallback(async (v: Variant) => {
    const variant = v;
    try {
      // 关键：浮窗默认面板形态是「完整面板」——预览必须先切到 HUD 档，
      // 否则推了载荷也只会渲染完整面板（本页走的是与设置页同一个真相源 + 跨窗广播）。
      writePanelForm('hud', { preview: true, source: 'preview-push' });
      writeHudPreviewVariant(variant);
      await invoke('overlay_show');
      // 不传 origin ⇒ 不属助手会话（F-84 显示会话闸门只拦 origin='assistant' 的载荷）
      await pushBattleState(buildMock(variant));
      setNote(`已推送：${variant}（浮窗应出现在屏幕右侧）`);
      setVariant(variant);
    } catch (e) {
      setNote(`推送失败：${String(e)}`);
    }
  }, []);

  // 自动续推：预览页在前台时每 2s 重推一次，保证 HUD 稳定在屏（dev 专用行为）
  useEffect(() => {
    if (!autoPush) return;
    const timer = window.setInterval(() => {
      void send(variant);
    }, 2000);
    return () => window.clearInterval(timer);
  }, [autoPush, variant, send]);
  return (
    <div style={{ padding: 24, fontFamily: 'system-ui', lineHeight: 1.7 }}>
      <h2 style={{ margin: 0 }}>战场 HUD 合成态预览（开发构建专用）</h2>
      <p style={{ color: '#666', marginTop: 6 }}>
        不开游戏即可验版式：三块位置 / buff 换行 / 技能池空态 / 局势条遮挡 / 两档切换 / 观战换轨。
        数据正确性仍需真机走查（见 <code>docs/reviews/实机走查_ADR223_HUD_20261029.md</code>）。
      </p>
      <div style={{ display: 'flex', flexWrap: 'wrap', gap: 10, margin: '14px 0' }}>
        <button onClick={() => void send('participate')}>推送 · 参战态（正常数据）</button>
        <button onClick={() => void send('spectate')}>推送 · 观战态（标签换轨 + 隐藏推断）</button>
        <button onClick={() => void send('edge')}>推送 · 极端态（buff 9 枚 / 技能池空 / hpMax 未知）</button>
        <button
          onClick={async () => {
            // ADR-223 机制验证：强制整窗穿透 3 秒（绕过区域命中，直接走 tao 穿透路径），
            // 用来把「机制是否生效」与「卡片恰好压在目标按钮上」两件事分开。
            try {
              await invoke('overlay_set_click_through', { enabled: true });
              setNote('已强制整窗穿透 3 秒——现在点下面的窗口试试；3 秒后自动恢复');
              window.setTimeout(() => {
                void invoke('overlay_set_click_through', { enabled: false }).catch(() => {});
                setNote('穿透已恢复（区域命中继续生效）');
              }, 3000);
            } catch (e) {
              setNote(`强制穿透失败：${String(e)}`);
            }
          }}
        >
          强制整窗穿透 3 秒
        </button>
        <button
          onClick={() => {
            // 只隐藏浮窗，**不改档位/预览模式**：这样再按推送能立刻回来（此前把 preview
            // 一起关掉，导致「关一次之后再开都不显示」，2026-10-29 实机）。
            writeHudPreviewVariant(null);
            void hideBattleOverlay();
            setNote('已退出预览（浮窗自驱注入已停止）');
          }}
        >
          清空浮窗
        </button>
      </div>
      <p style={{ color: '#334' }}>{note}</p>

      {/* 内联 HUD 预览：直接用 BattleHud 渲染在普通窗口里（绕开透明浮窗的呈现问题），
          用于验收版式与数据；生产构建不含本页（IS_DEV 条件路由）。 */}
      <div
        style={{
          position: 'relative',
          width: 384,
          height: 620,
          background: '#101820',
          border: '1px solid #2a3a2f',
          borderRadius: 8,
          overflow: 'hidden',
          marginTop: 8,
        }}
      >
        <BattleHud
          contained
          state={parseForHud(buildMockBattleState(variant as HudPreviewVariant))}
        />
      </div>
      <label style={{ display: 'inline-flex', alignItems: 'center', gap: 6, fontSize: 13, color: '#333' }}>
        <input type="checkbox" checked={autoPush} onChange={(e) => setAutoPush(e.target.checked)} />
        自动续推（每 2 秒，防止浮窗被藏/被切档后不再出现）
      </label>
      <ol style={{ color: '#555', fontSize: 13 }}>
        <li>推送后浮窗若没出现：先看是否被「记录模式」抑制（设置 → 记录模式）。</li>
        <li>浮窗内切「完整面板」→ 再切回「战场 HUD」，验双向切换与档位记忆。</li>
        <li>设置页「面板形态」行切换后回浮窗，验跨窗即时同步（不需重启）。</li>
      </ol>
    </div>
  );
}


/** 把合成态对象直接当 BattleStateView 用（仅 dev 预览页；字段缺失由组件条件渲染兜底）。 */
function parseForHud(mock: Record<string, unknown>): BattleStateView {
  return mock as unknown as BattleStateView;
}
