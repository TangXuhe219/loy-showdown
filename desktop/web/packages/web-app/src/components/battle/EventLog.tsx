/**
 * 回合事件结构化日志（AI 对战 = 在线人人对战 共享，2026-09-02 方案 §7-3）
 *
 * 实际实现效果：
 * - 输入 = 文本事件行（AI：引擎 snapshot.log 片段；Online：服务端日志行），
 *   统一做轻量结构化分类：回合标记 / 阵亡 / 换人 / 伤害 / 阶段 / 效果 / 其他
 * - 输出 = 逐行渲染：回合标题加粗分段、事件行前置着色圆点（与 Flutter TurnReport
 *   视觉语义一致：倒下红、上场/换人蓝、伤害橙、阶段灰、效果紫）
 * - 不编造数据：引擎/WASM 未暴露结构化事件对象（TurnReport），伤害等明细以日志原文呈现；
 *   深度事件化（引擎 events 导出）列为专项。
 * - 2026-09-08 会话O：新增 logLineView（单行着色/缩进视图）+ groupLogByTurn（按回合分组）
 *   导出，供互搏页回合折叠日志与关键事件横幅复用（引擎文本行的共享渲染路径；
 *   服务端协议事件走 battleEventView.eventToView，两者着色语义保持一致）。
 */
import { useMemo } from 'react';
import type { CSSProperties } from 'react';
import { colors, battleState, borderRadius } from '@loyshowdown/shared-ui';

type LogKind = 'turn' | 'faint' | 'switch' | 'damage' | 'phase' | 'effect' | 'plain';

const KIND_COLOR: Record<LogKind, string> = {
  turn: colors.text,
  faint: battleState.danger,
  switch: battleState.info, // v1.9：换人蓝统一 info（原 #1e88e5 与 Android 2196F3 近义漂移）
  damage: battleState.warn,
  phase: colors.textTertiary,
  effect: battleState.poison, // v1.9：效果紫统一 poison（原 #8e24aa）
  plain: colors.textSecondary,
};

/** 单行轻量分类（中英文通用关键词；命中优先高者先）。 */
export function classifyLogLine(line: string): LogKind {
  if (/═══|回合|回合\s*\d|战斗开始|对局|行动/.test(line)) return 'turn';
  if (/倒下|阵亡|fainted|倒下了|淘汰/.test(line)) return 'faint';
  if (/上场|换人|替换|switch/.test(line)) return 'switch';
  if (/伤害|造成|受到|damage|暴击|miss|未命中/.test(line)) return 'damage';
  if (/阶段|技能阶段|行动阶段|结算/.test(line)) return 'phase';
  if (/特性|共鸣|首领化|进化|效果|印记|buff|debuff|状态|恢复|治疗/.test(line)) return 'effect';
  return 'plain';
}

/** 是否「回合标题行」（分隔/回合标记）。 */
function isTurnHeader(line: string): boolean {
  return /═══/.test(line) || /^──\s*回合/.test(line) || /回合\s*\d+\s*──/.test(line);
}

// ── 会话O（2026-09-08）：文本行 → 结构化视图 导出（互搏页回合折叠日志/关键事件横幅复用；
//    与服务端协议通道的 battleEventView.eventToView 构成两条共享渲染路径：引擎文本行走本模块） ──

/** 单行渲染视图（对齐 Flutter debug_battle_turn_report_panel _FormattedLineWidget 着色/缩进语义） */
export interface LogLineView {
  /** 着色（阵亡红/换人蓝/伤害橙/阶段灰/效果紫/回合标题深色） */
  color: string;
  /** 是否加粗（回合标题/阶段标题） */
  bold: boolean;
  /** 缩进级别（回合标题 0 / 阶段标题 0 / 事件行 1，渲染层 ×12px） */
  indent: number;
  /** 是否回合/阶段标题行 */
  isHeader: boolean;
}

/** 引擎文本行 → 行视图（只做轻量分类着色，不改写文本、不编造结构） */
export function logLineView(line: string): LogLineView {
  const kind = classifyLogLine(line);
  if (kind === 'turn') return { color: KIND_COLOR.turn, bold: true, indent: 0, isHeader: true };
  if (kind === 'phase') return { color: KIND_COLOR.phase, bold: true, indent: 0, isHeader: true };
  return {
    color:
      kind === 'faint'
        ? KIND_COLOR.faint
        : kind === 'switch'
          ? KIND_COLOR.switch
          : kind === 'damage'
            ? KIND_COLOR.damage
            : kind === 'effect'
              ? KIND_COLOR.effect
              : KIND_COLOR.plain,
    bold: false,
    indent: 1,
    isHeader: false,
  };
}

/** 单回合日志块（互搏页按回合折叠用） */
export interface LogTurnGroup {
  /** 行动回合号（引擎「═══ 行动回合 N」解析；null = 首个回合标记前的准备段） */
  turn: number | null;
  /** 回合标题行（含「═══ 行动回合 N | 自然回合 M ═══」原文） */
  header: string;
  /** 该回合内的事件行（保留原 log 全局下标，供选择模式导出） */
  lines: Array<{ line: string; index: number }>;
}

/** 引擎平铺日志 → 按回合分组（「═══ 行动回合 N」为分块锚点；═══ 阶段行归入当前块）。
    对齐 Flutter DebugBattleTurnReportPanel _TurnExpansionTile 按回合折叠结构。 */
export function groupLogByTurn(lines: string[]): LogTurnGroup[] {
  const groups: LogTurnGroup[] = [];
  let current: LogTurnGroup | null = null;
  lines.forEach((line, index) => {
    const turnMatch = /═══\s*行动回合\s*(\d+)/.exec(line);
    if (turnMatch) {
      current = { turn: Number(turnMatch[1]), header: line, lines: [] };
      groups.push(current);
      return;
    }
    if (!current) {
      // 首个回合标记前的准备段（开局铺场/入场日志）
      current = { turn: null, header: '', lines: [] };
      groups.push(current);
    }
    current.lines.push({ line, index });
  });
  return groups;
}

export function EventLog({ lines, maxLines = 6, style }: { lines: string[]; maxLines?: number; style?: CSSProperties }) {
  // 分类只依赖 lines/maxLines：父页高频重渲染（飘字/倒计时）时不再逐行重跑正则
  const rows = useMemo(
    () =>
      lines
        .slice(-maxLines)
        .map((line, i) => ({ line, i, kind: classifyLogLine(line), turnHeader: isTurnHeader(line) })),
    [lines, maxLines],
  );
  if (rows.length === 0) return null;
  return (
    <div
      data-testid="structured_event_log"
      style={{
        display: 'flex',
        flexDirection: 'column',
        gap: 3,
        fontSize: 12,
        lineHeight: 1.5,
        ...style,
      }}
    >
      {rows.map(({ line, i, kind, turnHeader }) => {
        if (turnHeader) {
          return (
            <div key={`${i}-${line.slice(0, 12)}`} style={{ fontWeight: 700, color: colors.text, marginTop: i > 0 ? 4 : 0 }}>
              {line}
            </div>
          );
        }
        return (
          <div key={`${i}-${line.slice(0, 12)}`} style={{ display: 'flex', gap: 6, alignItems: 'baseline', color: colors.textSecondary }}>
            <span style={{ width: 6, height: 6, borderRadius: borderRadius.sm, flexShrink: 0, background: KIND_COLOR[kind], transform: 'translateY(-1px)' }} />
            <span style={{ whiteSpace: 'pre-wrap', color: kind === 'faint' ? battleState.danger : kind === 'damage' ? battleState.warn : undefined }}>{line}</span>
          </div>
        );
      })}
    </div>
  );
}
