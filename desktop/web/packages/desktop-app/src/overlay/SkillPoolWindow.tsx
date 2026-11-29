// @theme-fixed: 浮窗 HUD 固定深色视觉语境（压在游戏画面上，独立于应用主题；ADR-274 §3.3 overlay 组）
/**
 * ADR-223 D1 二次修订（2026-10-30）· **敌方技能池独立窗**。
 *
 * 形态依据（用户对标同类工具）：分散信息块走全屏透明叠层；**要滚动/可交互的那一块必须
 * 单独开窗**——透明叠层整窗穿透，滚动列表放进去既滚不动也会把点击漏给游戏。
 *
 * 本窗是**不透明可交互**小卡（`overlay.html?panel=skillpool`），职责只有三件：
 * 1. 敌方技能池（名字 / 基础威力 / 伤害区间，来源标注实时 or 待协议）；
 * 2. 顶部拖动带（无标题栏窗口的唯一移动入口）；
 * 3. 「完整面板」切档按钮（ADR-223 D1 双档入口的单点，设置页同效）。
 *
 * 数据零新面（L2-018）：`enemy.skills` 与完整面板同一 DTO。
 * ★ ADR-351 B3①（P3 Batch C，2026-11-17）：区间数值改读快照 `damageRatioLines`
 * （per=most/hpPct 折算，Rust 单源直出；行序与 `enemy.skills` 序 1:1）。快照缺席 /
 * 行 `text = null` ⇒ 该行回落技能威力显示（unknown 渲染，不回落本地折算副本）。
 */

import React from 'react';
import { getCurrentWindow } from '@tauri-apps/api/window';
import { useTranslation } from 'react-i18next';
import type { BattleStateView } from './OverlayRoot';
import { writePanelForm } from '../lib/assistantPanelForm';

export default function SkillPoolWindow(props: { state: BattleStateView | null }): React.ReactElement {
  const { t } = useTranslation();
  const s = props.state;
  const spectate = s?.viewMode === 'spectate';
  const skills = s?.enemy?.skills ?? [];
  const live = s?.enemy?.skillsSource === 'protocol';

  return (
    <div
      style={{
        height: '100vh',
        boxSizing: 'border-box',
        display: 'flex',
        flexDirection: 'column',
        borderRadius: 10,
        overflow: 'hidden',
        border: '1px solid rgba(120,200,140,0.28)',
        background: 'linear-gradient(180deg, #13211a 0%, #0d1712 100%)',
      }}
    >
      {/* 拖动带 + 切档入口 */}
      <div
        data-tauri-drag-region
        onMouseDown={(e) => {
          if (e.button !== 0) return;
          e.preventDefault();
          void getCurrentWindow().startDragging().catch(() => {});
        }}
        style={{
          flex: '0 0 20px',
          cursor: 'grab',
          background: 'rgba(120,200,140,0.10)',
          borderBottom: '1px solid rgba(120,200,140,0.18)',
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'space-between',
          padding: '0 6px',
          color: 'rgba(200,225,210,0.55)',
          fontSize: 10,
          userSelect: 'none',
        }}
      >
        <span>{spectate ? t('win_hud_skills_opponent') : t('win_hud_skills_enemy')}</span>
        <button
          onMouseDown={(e) => e.stopPropagation()}
          onClick={() => void writePanelForm('full', { source: 'skillpool-bar' })}
          style={{
            pointerEvents: 'auto',
            background: 'rgba(120,200,140,0.16)',
            border: '1px solid rgba(120,200,140,0.35)',
            borderRadius: 6,
            color: '#cfe3d6',
            fontSize: 10,
            padding: '1px 8px',
            cursor: 'pointer',
          }}
        >
          {t('win_hud_switch_full', '完整面板')}
        </button>
      </div>

      {/* 来源标注（协议实时 / 待协议） */}
      <div
        style={{
          flex: '0 0 auto',
          padding: '3px 8px 0',
          fontSize: 10,
          opacity: 0.65,
          display: 'flex',
          justifyContent: 'space-between',
        }}
      >
        <span>{s?.turn != null ? `${t('win_hud_turn')} ${s.turn}` : '—'}</span>
        <span>{live ? t('win_hud_skills_live') : t('win_hud_skills_pending')}</span>
      </div>

      {/* 技能池列表（本窗唯一可滚动区） */}
      <div style={{ flex: '1 1 auto', overflowY: 'auto', padding: '4px 8px 8px' }}>
        {skills.map((sk, i) => {
          // ADR-351 B3①：伤害区间改读快照 damageRatioLines（行序与 skills 序 1:1；
          // null = 该行不显示 ⇒ 回落威力，快照缺席同此——unknown 渲染）。
          const range = s?.protocol?.panel?.damageRatioLines?.[i]?.text ?? null;
          return (
            <div
              key={`${sk.name ?? 'sk'}-${i}`}
              style={{
                display: 'flex',
                justifyContent: 'space-between',
                gap: 8,
                padding: '2px 0',
                borderBottom: '1px solid rgba(120,200,140,0.08)',
              }}
            >
              <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                {sk.name}
              </span>
              <span style={{ opacity: 0.8, flex: '0 0 auto', fontVariantNumeric: 'tabular-nums' }}>
                {range ?? (sk.power > 0 ? sk.power : '—')}
              </span>
            </div>
          );
        })}
        {skills.length === 0 && (
          <div style={{ opacity: 0.5, paddingTop: 6 }}>
            {s ? '—' : '等待对局数据…'}
          </div>
        )}
      </div>
    </div>
  );
}
