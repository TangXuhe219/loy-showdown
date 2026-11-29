// @theme-fixed: 浮窗 HUD 固定深色视觉语境（压在游戏画面上，独立于应用主题；ADR-274 §3.3 overlay 组）
import React from 'react';
import type { AdvisorActionRow, AdvisorPageModel } from './pageModel';
import './advisorPage.css';

/**
 * 悬浮助手 · AI 军师页（ADR-206 D4 · B5 · Windows 形态）。
 *
 * 纯视图：模型由 `buildAdvisorPageModel` 装配（我方动作价值 + E4 敌方价值 + 指挥档文本）。
 *
 * 布局（用户定稿）：**左我方 / 右敌方两列并排**（不堆叠、不切 Tab），下方文本区两档。
 * - 两列同视角：都是「我方胜率」；右列按胜率升序（最危险在上），不做 1−x 翻转；
 * - E4 不可用时右列标 `暂无价值估算`，只给预测概率（`estimated`），禁止反推冒充。
 */

/**
 * 军师前提（2026-11-13 局9 · 用户口径：「让 AI 军师吃到有效的前提，并让用户知道它基于什么」）。
 *
 * 每项三态：`ok` = 该前提有可靠证据；`degraded` = 有值但来源弱（建议仅供参考）；
 * `unknown` = 缺失（此时建议要么停发、要么必须显式标注）。
 */
export interface AdvisorPremise {
  key: string;
  label: string;
  status: 'ok' | 'degraded' | 'unknown';
  detail?: string;
}

export interface AdvisorPageProps {
  model: AdvisorPageModel;
  /** 前提条：先于建议呈现，让用户一眼看清「这次建议基于什么」。 */
  premises?: AdvisorPremise[];
  mode: 'command' | 'analysis';
  onModeChange: (mode: 'command' | 'analysis') => void;
  /** 分析档附带的原始文案（局面总结 + 理由 + 标注）。 */
  analysis: { summary: string; reason: string; annotations: string[] };
}

export function AdvisorPage(props: AdvisorPageProps): React.ReactElement {
  const { model } = props;
  return (
    <div className="ad-page" data-testid="advisor_page">
      {/* ★ 2026-11-13 局9：**前提条**（先呈现"基于什么"，再呈现结论）。
          旧实现只给结论/或直接停发不说原因 ⇒ 用户无法判断建议是否可信。 */}
      {props.premises && props.premises.length > 0 && (
        <div className="ad-premises" data-testid="advisor_premises">
          {props.premises.map((p) => (
            <span key={p.key} className={`ad-prem ad-prem-${p.status}`} title={p.detail || ''}>
              <i>{p.status === 'ok' ? '✓' : p.status === 'degraded' ? '△' : '?'}</i>
              {p.label}
            </span>
          ))}
        </div>
      )}
      <div className="ad-head">
        <span className="ad-title">AI 军师</span>
        {/* ★ ADR-423 D2：能力矩阵停发时不提示「双列胜率」（双列已整体不渲染）。 */}
        {!model.blocked && (
          <span className="ad-hint">
            {model.enemyEstimated ? '敌列：暂无价值估算' : '双列同视角：我方胜率'}
          </span>
        )}
        <span className="ad-flex" />
        <div className="ad-modes">
          {(['command', 'analysis'] as const).map((m) => (
            <button
              key={m}
              data-testid={`advisor_mode_${m}`}
              className={props.mode === m ? 'on' : ''}
              onClick={() => props.onModeChange(m)}
            >
              {m === 'command' ? '指挥' : '分析'}
            </button>
          ))}
        </div>
      </div>

      {/* ★ ADR-423 D2：模式级停发 ⇒ 双列**整体不渲染**（不是空表 + 占位文案：空列仍会
          暗示「有数据但没算完」，而真实原因是该模式没有回合流）。 */}
      {!model.blocked && (
        <div className="ad-cols">
          <ActionColumn
            title="我方 · 动作价值"
            side="my"
            rows={model.myActions}
            empty="暂无建议"
            showDelta
          />
          <div className="ad-divider" />
          <ActionColumn
            title={model.enemyEstimated ? '敌方 · 预测（无价值估算）' : '敌方 · 若这么做我方胜率'}
            side="enemy"
            rows={model.enemyActions}
            empty="暂无预测"
            showDelta={false}
          />
        </div>
      )}

      <div className="ad-text" data-testid="advisor_text">
        {props.mode === 'analysis' ? (
          <>
            <div className="ad-line strong">{props.analysis.summary || '暂无局面总结'}</div>
            {props.analysis.reason && <div className="ad-line">{props.analysis.reason}</div>}
            {props.analysis.annotations.slice(0, 3).map((a) => (
              <div className="ad-line dim" key={a}>· {a}</div>
            ))}
          </>
        ) : (
          <>
            <div className="ad-line strong" data-testid="advisor_conclusion">
              {model.blocked ? model.blocked.conclusion : model.briefing.conclusion}
            </div>
            {model.briefing.enemyTendencies.map((t, i) => (
              <div className="ad-tend" key={`${t.text}-${i}`}>
                <span className="ad-dot">·</span>
                <span className="ad-tend-text">{t.text}</span>
                {t.evidence.length > 0 && (
                  <span className="ad-ev" title={t.evidence.join(' / ')}>
                    〔{t.evidence[0].replace(/^模型输出：/, '').replace(/^协议账本：/, '')}〕
                  </span>
                )}
              </div>
            ))}
            {model.briefing.risk && (
              <div className="ad-line risk">风险：{model.briefing.risk}</div>
            )}
          </>
        )}
      </div>

      {/* ★ ADR-369（用户拍板）：**战前分析常驻区**——开局生成、可随时展开查看、对局后
          保留（主窗留存在本地仓，DTO 下发最新一条 + 历史摘要）。内容是先验假设，来源
          随附（dataNotes），不是真值。 */}
      {model.starterAnalysis && (
        <details className="ad-starter" data-testid="advisor_starter_analysis">
          {/* ★ ADR-377 G27-5（用户：「这个区域应该要可以折叠才对」）：默认收起，点击展开；
              去掉 open —— 常驻区默认折叠省高度，要看再点。 */}
          <summary className="ad-starter-head">
            ▸ 战前分析 · {new Date(model.starterAnalysis.at).toLocaleString()} · {model.starterAnalysis.mySummary}
            ｜{model.starterAnalysis.enemySummary}
            {model.starterAnalysis.recommendedSlot != null
              ? ` · 建议首发 ${model.starterAnalysis.recommendedSlot + 1} 号位`
              : ''}
          </summary>
          {model.starterAnalysis.sections.map((s) => (
            <div className="ad-starter-sec" key={s.title}>
              <div className="ad-line strong">{s.title}</div>
              {s.lines.map((l, i) => (
                <div className="ad-line dim" key={`${s.title}-${i}`}>
                  · {l}
                </div>
              ))}
            </div>
          ))}
          {model.starterAnalysis.sections.length === 0 && (
            <div className="ad-line">{model.starterAnalysis.text}</div>
          )}
          {model.starterAnalysis.dataNotes.length > 0 && (
            <div className="ad-line dim">来源：{model.starterAnalysis.dataNotes.join('；')}</div>
          )}
          {model.starterAnalysis.history.length > 1 && (
            <div className="ad-line dim">
              历史：
              {model.starterAnalysis.history
                .slice(1, 5)
                .map((h) => `${new Date(h.at).toLocaleString()}（${h.mySummary}/${h.enemySummary}）`)
                .join(' · ')}
            </div>
          )}
        </details>
      )}
    </div>
  );
}

function ActionColumn(props: {
  title: string;
  side: 'my' | 'enemy';
  rows: AdvisorActionRow[];
  empty: string;
  showDelta: boolean;
}): React.ReactElement {
  return (
    <div className={`ad-col ad-col-${props.side}`}>
      <div className="ad-col-title">{props.title}</div>
      {props.rows.length === 0 && <div className="ad-line dim">{props.empty}</div>}
      {props.rows.map((row) => (
        <div className="ad-row" key={row.actionId} data-testid={`advisor_row_${props.side}_${row.actionId}`}>
          <span className="ad-label" title={row.actionId}>{row.label}</span>
          {row.winRate != null ? (
            <span className="ad-rate">{(row.winRate * 100).toFixed(0)}%</span>
          ) : row.probability != null ? (
            <span className="ad-rate dim">{(row.probability * 100).toFixed(0)}%</span>
          ) : null}
          {props.showDelta && row.deltaVsBaseline != null && (
            <span className={`ad-delta ${row.deltaVsBaseline >= 0 ? 'up' : 'down'}`}>
              {row.deltaVsBaseline >= 0 ? '+' : ''}
              {(row.deltaVsBaseline * 100).toFixed(1)}pp
            </span>
          )}
          {row.bestResponseLabel && (
            <span className="ad-best" title={`我方最优应对：${row.bestResponseLabel}`}>
              →{row.bestResponseLabel}
            </span>
          )}
        </div>
      ))}
      {props.side === 'enemy' && props.rows.some((r) => r.estimated) && (
        <div className="ad-line dim">预测值非价值估算（引擎矩阵不可构建）</div>
      )}
    </div>
  );
}

/**
 * 从浮窗 DTO 装配军师页模型（ADR-206 D4/D7）。
 *
 * - 左列：`advice.actionValues`（全量动作价值，含 Δ；无搜索证据时为空——不编值）；
 * - 右列：E4 `enemyActionValues`（我方胜率升序 + 最优应对）；缺失时用预测概率占位
 *   （`estimated=true`，**禁止**把左列数值搬过来冒充）；
 * - 指挥档：一句结论（动作 + 胜率 + Δ + 置信档）+ ≤3 条倾向（每条带证据锚点）+ 风险。
 */
export function buildAdvisorPageModel(input: {
  advice: {
    thinking: boolean;
    summary: string;
    bestAction: string;
    /** 2026-11-01：可空——模型未区分时降级为「—」（不再显示恒 100%）。 */
    myWinRate: number | null;
    myWinRateDelta: number | null;
    actionValues: Array<{ name: string; winRate: number | null; delta: number | null }>;
    /** ADR-206 D4：展示名 → action_id（旧载荷缺省 = 回落 name 前缀）。 */
    actionIds?: Record<string, string>;
    alternatives: Array<{ name: string; winRate: number | null }>;
    enemyPrediction: string;
    tendency: string;
    risk: string;
    annotations: string[];
    state: 'ok' | 'unavailable';
  };
  enemyActionValues: {
    enemy_actions: Array<{
      action_id: string;
      label: string;
      my_win_rate: number;
      best_response_label: string;
    }>;
  } | null;
  /** 已收束回合的敌方动作（拼证据锚点；空 = 只用模型输出证据）。 */
  ledger: Array<{ round: number; enemyAction: string }>;
  /**
   * 讲解块可用性（ADR-316 D5 端能力位）：Windows 有 BYOK 链（服务端档案 + 流式）
   * ⇒ 传 true；无该能力的端（Android 本批）不传，军师页整块不渲染。
   */
  explainAvailable?: boolean;
  /** ★ ADR-369：本局战前分析（军师 tab 常驻区；主窗留存经 DTO 下发）。 */
  starterAnalysis?: AdvisorPageModel['starterAnalysis'];
  /**
   * ★ ADR-423 D2：能力矩阵停发结论（模式级门槛命中时）。
   *
   * 有值 ⇒ 模型只保留结论句、清空双列（避免本地模拟态继续呈现我方/敌方胜率数字）。
   */
  blockedConclusion?: string | null;
}): AdvisorPageModel {
  const a = input.advice;
  const myRows: AdvisorActionRow[] = (a.actionValues.length > 0
    ? a.actionValues.map((v) => ({
        // 主键 = action_id（引擎 action_ids 映射；明/暗与共鸣组合展示名会撞名）。
        // 旧引擎产物缺表 → `name:` 前缀回落，避免与 E4 的 action_id 空间混用。
        actionId: a.actionIds?.[v.name] ?? `name:${v.name}`,
        label: v.name,
        winRate: v.winRate,
        deltaVsBaseline: v.delta ?? undefined,
        estimated: false,
      }))
    : [
        {
          actionId: a.actionIds?.[a.bestAction] ?? `name:${a.bestAction}`,
          label: a.bestAction,
          winRate: a.myWinRate,
          deltaVsBaseline: a.myWinRateDelta ?? undefined,
          estimated: false,
        },
      ]
  ).sort((x, y) => (y.winRate ?? 0) - (x.winRate ?? 0));

  const e4 = input.enemyActionValues;
  const enemyRows: AdvisorActionRow[] = e4
    ? e4.enemy_actions.map((r) => ({
        actionId: r.action_id,
        label: r.label,
        winRate: r.my_win_rate,
        estimated: false,
        bestResponseLabel: r.best_response_label || null,
      }))
    : [];

  const conclusion =
    a.state === 'unavailable'
      ? '暂无引擎建议（会话未就绪或已终局）'
      : a.bestAction
        ? `本回合：${a.bestAction}（胜率 ${a.myWinRate == null ? '—（暂未校准）' : `${(a.myWinRate * 100).toFixed(0)}%`}${
            a.myWinRateDelta != null
              ? `，${a.myWinRateDelta >= 0 ? '+' : ''}${(a.myWinRateDelta * 100).toFixed(1)}pp`
              : ''
          }，置信${confidenceTier(a.actionValues.length)}）`
        : '暂无引擎建议（等待本回合搜索完成）';

  const tendencies: AdvisorPageModel['briefing']['enemyTendencies'] = [];
  if (a.enemyPrediction) {
    tendencies.push({ text: `预测：${a.enemyPrediction}`, evidence: ['模型输出：敌方动作概率'] });
  }
  if (a.tendency) {
    tendencies.push({ text: `风格：${a.tendency}`, evidence: ['模型输出：倾向后验'] });
  }
  input.ledger
    .slice()
    .reverse()
    .filter((r) => r.enemyAction)
    .slice(0, 2)
    .forEach((r) => {
      tendencies.push({
        text: `R${r.round} ${r.enemyAction}`,
        evidence: [`协议账本：R${r.round}`],
      });
    });

  return {
    myActions: myRows,
    enemyActions: enemyRows,
    enemyEstimated: !e4,
    briefing: {
      conclusion,
      enemyTendencies: tendencies.slice(0, 3),
      risk: a.risk || undefined,
    },
    mode: 'command',
    explainAvailable: input.explainAvailable === true,
    ...(input.starterAnalysis !== undefined ? { starterAnalysis: input.starterAnalysis } : {}),
    // ★ ADR-423 D2：模式级停发——只留结论句，双列清空（我方/E4 敌方的胜率数字一律不渲染）。
    ...(input.blockedConclusion
      ? {
          blocked: { conclusion: input.blockedConclusion },
          myActions: [],
          enemyActions: [],
        }
      : {}),
  };
}

/** 置信档：动作价值表为空 = 低（无搜索证据）；有表但样本少也标低（诚实标注）。 */
function confidenceTier(actionCount: number): string {
  if (actionCount >= 3) return '高';
  if (actionCount >= 2) return '中';
  return '低';
}
