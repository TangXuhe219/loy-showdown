// @theme-fixed: 浮窗 HUD 固定深色视觉语境（压在游戏画面上，独立于应用主题；ADR-274 §3.3 overlay 组）
/**
 * ADR-223 D1/D2 · 战场 HUD 档：紧凑贴边块渲染分支。
 *
 * 与完整面板（BattleCard 三页/五页 IA）共用同一 `BattleStateView` 数据层，
 * 只分渲染分支（L1-016）；数据通道零新面（L2-018 复用）：
 * - 左上我方块：HP 绝对值 / 速度 / 性格与个体 / buff·印记 chips
 * - 右上敌方块：HP 百分比 / 速度区间 / 配置推断 / buff·印记 chips
 * - 右侧敌方技能池列（协议优先面，标来源）
 * - 底部中性局势条（回合 / 生命格 / 天气）
 *
 * 布局纪律（实机走查 P0-1，2026-10-29）：根节点用 **`position:fixed; inset:0`** 锚窗口，
 * 禁 `height:100%` —— 浮窗内容根是 content-sized flex column（无确定高度），百分比高度
 * 会解析成 auto ⇒ 根高 0，绝对定位子元素（技能池/局势条/切换按钮）全部落到窗口外。
 *
 * 宽度纪律（P1-5）：两块 `maxWidth:calc(50% - 14px)` + 文本省略；chip 区限高滚动，
 * 禁让 chip 把卡片撑过中线（浮窗最小宽 280，见 assistant_overlay.rs）。
 *
 * 观战态（ADR-221 D3）：`spectate/unknown` → 目标方/对手方标签、禁「我方/敌方」字样、
 * 隐藏身份推断区；**物种名照常显示**（观战禁的是身份归属，不是协议已见的对象信息）。
 */
import React, { useEffect } from 'react';
import { invoke } from '@tauri-apps/api/core';
import { getCurrentWindow } from '@tauri-apps/api/window';
import { useTranslation } from 'react-i18next';
import type { BattleStateView } from './OverlayRoot';
// ADR-351 P3 Batch C（2026-11-17）：B2 速度行 / B5 HP 拼串改消费 PanelSnapshot/v2
//（Rust 单源成文；快照缺席 ⇒ unknown 渲染 `—`，不回落本地推导副本——L1-016）。
import { activeHpLine } from './panelSnapshot';
import { weatherI18nKey } from '../lib/battleWeather';
import { diagLog } from '../lib/assistantCapture';

const card: React.CSSProperties = {
  background: 'rgba(12, 20, 16, 0.86)',
  borderRadius: 10,
  border: '1px solid rgba(120, 200, 140, 0.25)',
  padding: '6px 10px',
  color: '#d8e8dc',
  fontSize: 12,
  lineHeight: 1.45,
  pointerEvents: 'auto',
  // P1-5/P7：**不设 minWidth**——minWidth 会压过 maxWidth（窄窗 280 时 calc 只有 126，
  // 取 148 即左右重叠，2026-10-29 复验实测）。宽度只由 maxWidth 约束，内容换行/省略。
  maxWidth: 'calc(50% - 14px)',
  overflow: 'hidden',
  boxSizing: 'border-box',
};

const ellipsis: React.CSSProperties = {
  overflow: 'hidden',
  textOverflow: 'ellipsis',
  whiteSpace: 'nowrap',
};

function fmtSpeed(v?: number): string {
  return v && v > 0 ? String(Math.round(v)) : '—';
}

/**
 * 配置推断摘要（P1-3）：用载荷里**真实存在**的字段——`belief.configs.natures`
 * （性格候选，increased/decreased 语义）与 `extremes`（个体区间）；`petName` 已作标题，
 * 此处不重复。字段缺席 ⇒ 显「推断:—」（不伪造 configSummary）。
 *
 * ★ ADR-351 B4 **待决**（P3 Batch C 显式登记，勿在此消费快照 configRow）：本面是
 * 引擎**信念包络**（多解集区间/候选数），与快照 B4 的「单配置五槽」（性格名 + 原始
 * 档 IV 三槽）语义不同；随 Android B4 一起待用户拍板后统一切换（ADR-351 §表B B4）。
 */
function beliefSummary(s: BattleStateView, t: (k: string) => string): string {
  const b = s.enemy?.belief;
  if (!b?.hasBelief) return `${t('win_hud_infer')}:—`;
  const parts: string[] = [];
  const natures = b.configs?.natures ?? [];
  const seen = new Set<string>();
  for (const n of natures.slice(0, 2)) {
    const label = [n.increased, n.decreased].filter((x): x is string => !!x).join('/');
    if (label && !seen.has(label)) {
      seen.add(label);
      parts.push(label);
    }
  }
  const ext = b.extremes;
  if (ext?.min && ext?.max) {
    const dims = Object.keys(ext.min).filter((k) => typeof ext.max?.[k] === 'number');
    const spread = dims
      .map((k) => (ext.max?.[k] ?? 0) - (ext.min?.[k] ?? 0))
      .filter((v) => v > 0);
    if (spread.length > 0) {
      parts.push(`${t('win_hud_iv_range')}±${Math.max(...spread)}`);
    }
  }
  return `${t('win_hud_infer')}:${parts.length ? parts.join(' ') : '—'}`;
}

/** 场面 chips（P1-4 三源合并）：引擎 buffChips + 状态异常文本 + 侧印记。 */
interface Chip {
  text: string;
  stacks: number;
  kind: 'buff' | 'status' | 'mark';
}

function fieldSide(state: BattleStateView, sideIdx: 0 | 1): {
  pets?: Array<{ fainted?: boolean; freeze?: number; buffs?: string[]; buffChips?: Array<{ text: string; stacks: number }> }>;
  currentIdx?: number;
  pos_mark?: { name?: string; stacks?: number } | null;
  neg_mark?: { name?: string; stacks?: number } | null;
} | null {
  const fs = state.supervision?.fieldState as
    | {
        sides?: Array<{
          currentIdx?: number;
          pos_mark?: { name?: string; stacks?: number } | null;
          neg_mark?: { name?: string; stacks?: number } | null;
          pets?: Array<{
            fainted?: boolean;
            freeze?: number;
            buffs?: string[];
            buffChips?: Array<{ text: string; stacks: number }>;
          }>;
        }>;
      }
    | null
    | undefined;
  return (fs?.sides?.[sideIdx] ?? null) as ReturnType<typeof fieldSide>;
}

function buffChipsFor(state: BattleStateView, sideIdx: 0 | 1): Chip[] {
  const side = fieldSide(state, sideIdx);
  if (!side) return [];
  const cur = side.pets?.[side.currentIdx ?? 0] ?? side.pets?.find((p) => !p.fainted) ?? side.pets?.[0];
  const chips: Chip[] = [];
  for (const c of cur?.buffChips ?? []) chips.push({ text: c.text, stacks: c.stacks, kind: 'buff' });
  // 状态异常（冻结/灼烧/中毒/麻痹/寄生/眩晕）在引擎侧记在 buffs 文本数组 + freeze 计数，
  // 不进 buffChips（实机走查 P1-4）⇒ 此处并入，层数不可得按 1 显示（不猜）。
  for (const text of cur?.buffs ?? []) chips.push({ text, stacks: 1, kind: 'status' });
  if ((cur?.freeze ?? 0) > 0) chips.push({ text: '冻结', stacks: cur?.freeze ?? 1, kind: 'status' });
  // 印记（side 级）：协议真值面 pos_mark/neg_mark。
  for (const m of [side.pos_mark, side.neg_mark]) {
    if (m?.name) chips.push({ text: m.name, stacks: m.stacks && m.stacks > 0 ? m.stacks : 1, kind: 'mark' });
  }
  // 去重（同文本保留最大层数），上限 6 枚（P1-8 截断口径）
  const merged = new Map<string, Chip>();
  for (const c of chips) {
    const prev = merged.get(c.text);
    if (!prev || c.stacks > prev.stacks) merged.set(c.text, c);
  }
  return [...merged.values()].slice(0, 6);
}

const chipBg: Record<Chip['kind'], string> = {
  buff: 'rgba(120,200,140,0.18)',
  status: 'rgba(226,178,96,0.20)',
  mark: 'rgba(150,170,230,0.20)',
};

function ChipRow(props: { chips: Chip[]; align?: 'left' | 'right' }): React.ReactElement | null {
  if (props.chips.length === 0) return null;
  return (
    <div
      style={{
        display: 'flex',
        flexWrap: 'wrap',
        gap: 3,
        marginTop: 2,
        justifyContent: props.align === 'right' ? 'flex-end' : 'flex-start',
        // P1-5：限高，超出滚动（不把卡片撑爆）
        maxHeight: 46,
        overflowY: 'auto',
      }}
    >
      {props.chips.map((c, i) => (
        <span
          key={`${c.kind}-${c.text}-${i}`}
          style={{ background: chipBg[c.kind], borderRadius: 4, padding: '0 4px', ...ellipsis, maxWidth: '100%' }}
        >
          {c.text}
          {c.stacks > 1 ? `×${c.stacks}` : ''}
        </span>
      ))}
    </div>
  );
}

export function BattleHud(props: {
  state: BattleStateView;
  /** 保留签名兼容调用方；HUD 已改为只读叠层（切档走设置页），不再渲染切换按钮。 */
  onSwitchFull?: () => void;
  /**
   * 内嵌渲染（仅 dev 预览页）：根节点用 `absolute` 占满父容器，且**不驱动浮窗窗口**
   * （穿透/命中命令只对 overlay 窗口有意义，在主窗里调用会误改浮窗）。
   */
  contained?: boolean;
}): React.ReactElement {
  const { t } = useTranslation();
  const s = props.state;
  // ADR-223（实机定案 2026-10-29）：HUD = **只读叠层**，一律整窗穿透。
  // 反复实验证明「按区域接管点击」在实战里弊大于利：卡片恰好压在用户要点的目标按钮上，
  // 点击被 HUD 吃掉（甚至误触 HUD 自己的切换按钮造成 hud↔full 抖动、窗口反复显隐）。
  // 现在 HUD 档零交互：所有控制（切档）统一在设置页「面板形态」行。
  useEffect(() => {
    if (props.contained) return; // 内嵌预览不触碰浮窗窗口状态
    // 默认整窗穿透（HUD 只读）。同时启用 Rust 轮询线程：它是 **按住 Alt 临时交互** 与
    // **边缘 10px 抓取带（可拉窗）** 的实现体——穿透态 WebView 收不到鼠标/键盘事件，
    // 只能由 Rust 侧 GetCursorPos + GetAsyncKeyState 全局判定（见 assistant_overlay::hud_hit）。
    void invoke('overlay_set_hit_rects', { rects: [], enabled: true }).catch(() => {});
    void invoke('overlay_set_click_through', { enabled: true }).catch(() => {});
    // 跟随游戏窗口已上移到 OverlayRoot（按 panelForm 统一控制）：首发阶段 BattleHud
    // 还没挂载，也必须铺满游戏矩形，否则首发面板会被挤在 384 侧栏里。
    return () => {
      void invoke('overlay_set_hit_rects', { rects: [], enabled: false }).catch(() => {});
      // 卸载（切回完整面板 / 隐藏）时恢复可交互，交还既有 syncWindow 语义
      void invoke('overlay_set_click_through', { enabled: false }).catch(() => {});
    };
  }, []);
  const my = s.my;
  const en = s.enemy;
  // P1-2：标题取**当前出战**名（activeName），不用 roster[0]（首发槽 1，换宠后会与 HP/速度错配）
  const myName = my.activeName || my.roster?.[0]?.name || '';
  const enName = en.activeName || en.roster?.[0]?.name || '';
  const spectate = s.viewMode === 'spectate' || s.viewMode === 'unknown';
  const leftLabel = spectate ? t('win_hud_side_target') : t('win_hud_side_mine');
  const rightLabel = spectate ? t('win_hud_side_opponent') : t('win_hud_side_enemy');
  // 一次性渲染留痕（dev 诊断）：确认 HUD 真的挂载/画了，以及根节点尺寸
  React.useEffect(() => {
    const roots = document.querySelectorAll('[data-hud-root]');
    const el = roots[0] as HTMLElement | undefined;
    const r = el?.getBoundingClientRect();
    // eslint-disable-next-line no-console
    diagLog(
      'overlay',
      `HUD 渲染：viewMode=${s.viewMode ?? '-'} turn=${s.turn ?? '-'} 技能=${(s.enemy.skills ?? []).length} 根=${r ? `${Math.round(r.width)}x${Math.round(r.height)}@${Math.round(r.left)},${Math.round(r.top)}` : 'none'} vw=${window.innerWidth}x${window.innerHeight}`,
    );
  }, []);
  /**
   * 按住 Alt 在任意卡片上按下 ⇒ 拖动浮窗（HUD 无标题栏/无拖拽区，否则位置固定不可移）。
   * 仅非 contained（内嵌预览）启用；穿透态下鼠标事件到不了 WebView，故必须先按住 Alt
   * 让 Rust 轮询把窗口切回可交互。
   */
  const onDragStart = (e: React.MouseEvent) => {
    if (props.contained || !e.altKey) return;
    e.preventDefault();
    void getCurrentWindow().startDragging().catch(() => {});
  };
  /**
   * 呈现微踢（2026-10-30 实机）：HUD 内容高恒定 ⇒ 窗口尺寸不变化 ⇒ WebView2 可能不提交
   * 新的呈现帧（窗口 vis=True、DOM 已布局、屏幕零像素）。挂载后与 400ms 后各做一次
   * 「高+1 → 复原」，强制一次重排/呈现（视觉无感）。
   */
  useEffect(() => {
    if (props.contained) return;
    const kick = () => {
      const h = window.innerHeight;
      if (h < 100) return;
      void invoke('overlay_resize_height', { height: h + 1 }).catch(() => {});
      window.setTimeout(() => {
        void invoke('overlay_resize_height', { height: h }).catch(() => {});
      }, 60);
    };
    kick();
    const t = window.setTimeout(kick, 400);
    return () => window.clearTimeout(t);
  }, [props.contained]);
  const myChips = buffChipsFor(s, 0);
  const enChips = buffChipsFor(s, 1);
  const weather = weatherI18nKey(s.weather);
  return (
    // P0-1：锚窗口（fixed inset 0），禁 height:100%（父层无确定高度 ⇒ 根高塌成 0）
    <div
      data-hud-root
      style={{
        position: props.contained ? 'absolute' : 'fixed',
        inset: 0,
        pointerEvents: props.contained ? 'auto' : 'none',
      }}
    >
      {/* 左上：我方 / 观战目标方 */}
      <div onMouseDown={onDragStart} style={{ position: 'absolute', left: 8, top: 8, ...card }}>
        {spectate && (
          <div style={{ fontSize: 10, opacity: 0.65, lineHeight: 1.2, ...ellipsis }}>{leftLabel}</div>
        )}
        <div style={{ fontWeight: 600, ...ellipsis }}>
          {myName || (spectate ? '—' : leftLabel)}
          {typeof my.battleLevel === 'number' && my.battleLevel > 0 && (
            <span style={{ opacity: 0.8, marginLeft: 6 }}>
              Lv{my.battleLevel}
              {my.levelDownStacks && my.levelDownStacks > 0 ? ' ↓' : ''}
            </span>
          )}
          <span style={{ opacity: 0.75, marginLeft: 6 }}>
            {/* ADR-351 B5：我方 HP 全行改读快照 hpLine（Rust 单源成文，含 `N层冻结/`
                前缀与非 sane 退百分比形态）；快照缺席 ⇒ `—`（unknown 渲染，不崩）。 */}
            {activeHpLine(s.protocol?.panel, 'my') ?? '—'}
          </span>
        </div>
        <div>{t('win_hud_speed')} {fmtSpeed(my.engineStats?.speed ?? undefined)}</div>
        {!spectate && (() => {
          // 2026-10-30 纠偏：性格/个体取**当前出战**（按 activeName 匹配 roster），
          // 原实现恒读 roster[0]（首发槽 1）——换宠后与上方 HP/速度错配（P1-2 同类缺陷）。
          const cur = my.roster?.find((r) => r.name && r.name === my.activeName) ?? my.roster?.[0];
          if (!cur || (!cur.natureName && !cur.ivText)) return null;
          return (
            <div style={{ opacity: 0.85, ...ellipsis }}>
              {cur.natureName ?? ''} {cur.ivText ?? ''}
            </div>
          );
        })()}
        <ChipRow chips={myChips} />
      </div>

      {/* 右上：敌方 / 对手方 */}
      <div onMouseDown={onDragStart} style={{ position: 'absolute', right: 8, top: 8, ...card, textAlign: 'right' }}>
        {spectate && (
          <div style={{ fontSize: 10, opacity: 0.65, lineHeight: 1.2, ...ellipsis }}>{rightLabel}</div>
        )}
        <div style={{ fontWeight: 600, ...ellipsis }}>
          {enName || (spectate ? '—' : rightLabel)}
          {/* 2026-11-14 实机反馈（85ea08f 局）：敌方等级从未渲染——我方卡片有 Lv 而敌方没有，
              用户要看「双方等级」。数据层两侧同构（镜像共用构建器，battleLevel/levelDownStacks 均有），
              补对称渲染；敌方 battleLevel 缺席时优雅隐藏（不猜）。 */}
          {typeof en.battleLevel === 'number' && en.battleLevel > 0 && (
            <span style={{ opacity: 0.8, marginLeft: 6 }}>
              Lv{en.battleLevel}
              {en.levelDownStacks && en.levelDownStacks > 0 ? ' ↓' : ''}
            </span>
          )}
          <span style={{ opacity: 0.75, marginLeft: 6 }}>
            {/* ADR-351 B5：敌方 HP 全行改读快照 hpLine（`N层冻结/15%/100%` 百分比形态，
                取代旧 `15% · 50` 拼串——快照直出，端上零拼装〔拍板1〕）。 */}
            {activeHpLine(s.protocol?.panel, 'enemy') ?? '—'}
          </span>
        </div>
        {/* ADR-351 B2：敌方速度区间全行改读快照 speedLine（含「速 」前缀，Rust 单源）；
            旧 `enemySpeedRangeText` 本地副本已删（displayText.ts 整文件下线）。
            快照缺席 ⇒ unknown 渲染 `速度 —`。 */}
        <div>{s.protocol?.panel?.enemySpeedLine ?? `${t('win_hud_speed')} —`}</div>
        {!spectate && <div style={{ opacity: 0.85, ...ellipsis }}>{beliefSummary(s, t)}</div>}
        <ChipRow chips={enChips} align="right" />
      </div>

      {/* 右侧技能池列已迁出（ADR-223 D1 二次修订 2026-10-30）：技能池要滚动/可交互，
          放在整窗穿透的透明叠层里滚不动 ⇒ 独立成 `overlay.html?panel=skillpool` 小窗。 */}

      {/* 底部：中性局势条（只报事实，不做预测不猜身份） */}
      <div
       
        style={{
          position: 'absolute', left: '50%', transform: 'translateX(-50%)', bottom: 8,
          ...card, minWidth: 176, maxWidth: 'calc(100% - 16px)', textAlign: 'center',
          fontSize: 11, padding: '3px 10px',
        }}
      >
        <span style={{ opacity: 0.8 }}>{t('win_hud_turn')} {s.turn ?? '—'}</span>
        <span style={{ margin: '0 8px', opacity: 0.45 }}>|</span>
        <span>{t('win_hud_lives')} {my.aliveCount ?? '—'} : {en.aliveCount ?? '—'}</span>
        {weather && (
          <>
            <span style={{ margin: '0 8px', opacity: 0.45 }}>|</span>
            <span style={{ opacity: 0.85 }}>{t(weather)}</span>
          </>
        )}
      </div>

    </div>
  );
}
