// @theme-fixed: 浮窗 HUD 固定深色视觉语境（压在游戏画面上，独立于应用主题；ADR-274 §3.3 overlay 组）
import React, { useState } from 'react';
import i18n from 'i18next';
import type { AdvisorActionRow, AdvisorPageModel } from './pageModel';
import {
  adviceBestActionName,
  adviceRateText,
  adviceSampleLabel,
  type OverlayAdvice,
} from '../lib/assistantAdviceBlocks';
import type { TeamPlanLineView } from '@web/wasm/battleCore';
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
  /** RM-LINEUP-007 B：我方剧本计划线（主窗 Rust 计算后随 DTO 下发；缺省不渲染）。 */
  planLine?: TeamPlanLineView | null;
  /** RM-AI-031 呈现路：确定性重规划建议（wasm replanAdvice 透传；缺省/无触发不渲染）。 */
  planReplanAdvice?: import('../lib/assistantBattleMirror').PlanReplanAdviceView | null;
}

export function AdvisorPage(props: AdvisorPageProps): React.ReactElement {
  const { model } = props;
  const [starterOpen, setStarterOpen] = useState(false);
  const [showAllActions, setShowAllActions] = useState(false);

  // ADR-436 D4 / CORR-UI-039：前提 4 徽章已整体迁入「诊断」页，实战主画面不再挂出，
  // 聚焦「推荐主卡 + 左右双列 Top4 + 极简 1~2 行倾向」。
  const topAction = model.myActions[0];
  // ADR-474 D2：未就绪 ⇒ 主卡不发布占位首选（myActions[0] 只是 Q 最高的行，随后会被
  // 换掉 ⇒「推荐乱跳」最显眼的出口就在这）；胜率位同理不显示（结论句已带推演进度）。
  const heroHeadline = model.blocked
    ? model.blocked.conclusion
    : model.actionPending
      ? model.briefing.conclusion
      : topAction
        ? `推荐：${topAction.label}`
        : model.briefing.conclusion;
  // 2026-12-23（用户预览反馈）：档位标文案（与设置页三档同名；对局中只展示不可改）。
  const advisorModeText =
    model.advisorModeTag === 'local'
      ? '纯引擎'
      : model.advisorModeTag === 'explain'
        ? '引擎+讲解'
        : model.advisorModeTag === 'deep'
          ? '深度参与'
          : null;
  const maxRows = showAllActions ? 20 : 4;
  const hasMoreRows = model.myActions.length > 4 || model.enemyActions.length > 4;

  return (
    <div className="ad-page" data-testid="advisor_page">
      {/* 顶置推荐主卡：1 秒扫清本回合首要动作 + 指挥/分析/战前轻量切换 */}
      <div className="ad-hero" data-testid="advisor_conclusion">
        <span className="ad-hero-act">{heroHeadline}</span>
        {/* 2026-12-23 深度档接管：来源徽标（LLM 选招时主卡可辨——三档行为差异可观测）。 */}
        {model.pickedBy === 'llm' && !model.blocked && !model.actionPending && (
          <span
            className="ad-hero-tag"
            data-testid="advisor_hero_llm_tag"
            title="深度档 LLM 在引擎合法动作集内选招（校验通过写回；非法/超时自动回落引擎）"
          >
            LLM
          </span>
        )}
        {/* ADR-460 D4：胜率位 = 推荐动作的可展示胜率；样本不足 / 后台推演中时如实显示进度，不显示占位百分比。 */}
        {!model.blocked && !model.actionPending && topAction && model.rateText && (
          <span
            className={`ad-hero-rate${topAction.winRate == null ? ' dim' : ''}`}
            data-testid="advisor_hero_rate"
          >
            {model.rateText}
          </span>
        )}
        <div className="ad-hero-r">
          {/* 2026-12-23（用户预览反馈）：档位小字标——与设置联动、对局中只展示不可改；
              让用户知道当前呈现结果怎么来的（LLM 徽标再细分深度档内的来源）。 */}
          {advisorModeText && (
            <span
              className="ad-mode-tag"
              data-testid="advisor_mode_tag"
              title={`当前军师档位（在设置页切换）：${advisorModeText}——对局中不可更改`}
            >
              {advisorModeText}
            </span>
          )}
          <div className="ad-modes">
            {(['command', 'analysis'] as const).map((m) => (
              <button
                key={m}
                type="button"
                data-testid={`advisor_mode_${m}`}
                className={props.mode === m ? 'on' : ''}
                onClick={() => props.onModeChange(m)}
              >
                {m === 'command' ? '指挥' : '分析'}
              </button>
            ))}
          </div>
          {model.starterAnalysis && (
            <button
              type="button"
              data-testid="advisor_starter_toggle"
              className={`ad-pill-btn${starterOpen ? ' on' : ''}`}
              onClick={() => setStarterOpen((v) => !v)}
              title="查看开局战前分析摘要"
            >
              战前
            </button>
          )}
        </div>
      </div>

      {/* 2026-12-23 深度档接管：LLM 选招写回时引擎建议并列（小字两源对照，不丢弃）。 */}
      {model.pickedBy === 'llm' && !model.blocked && !model.actionPending && model.enginePickLabel && (
        <div className="ad-engine-pick" data-testid="advisor_engine_pick">
          引擎建议：{model.enginePickLabel}
          {model.enginePickLabel !== topAction?.label ? '（两源不同，可对照动作表胜率）' : '（两源一致）'}
        </div>
      )}

      {/* 战前分析按需展开（角部按钮触发，不再带长时间戳横插在正文中间） */}
      {starterOpen && model.starterAnalysis && (
        <div className="ad-starter-card" data-testid="advisor_starter_analysis">
          <div className="ad-starter-title">
            战前分析
            {model.starterAnalysis.recommendedSlot != null
              ? ` · 建议首发 ${model.starterAnalysis.recommendedSlot + 1} 号位`
              : ''}
          </div>
          {model.starterAnalysis.sections.map((s) => (
            <div className="ad-starter-sec" key={s.title}>
              <div className="ad-line strong">{s.title}</div>
              {s.lines.slice(0, 3).map((l, i) => (
                <div className="ad-line dim" key={`${s.title}-${i}`}>
                  · {l}
                </div>
              ))}
            </div>
          ))}
          {model.starterAnalysis.sections.length === 0 && (
            <div className="ad-line">{model.starterAnalysis.text}</div>
          )}
        </div>
      )}

      {/* RM-LINEUP-007 B：我方剧本计划线（参考线，不替你出招；默认展开） */}
      <PlanLineBlock plan={props.planLine ?? null} replanAdvice={props.planReplanAdvice ?? null} />

      {/* ADR-423 D2：模式级停发 ⇒ 双列整体不渲染 */}
      {!model.blocked && (
        <>
          <div className="ad-cols">
            <ActionColumn
              title="我方动作（胜率）"
              side="my"
              rows={model.myActions.slice(0, maxRows)}
              empty="暂无建议"
              showDelta
            />
            <div className="ad-divider" />
            <ActionColumn
              title={model.enemyEstimated ? '敌方预测' : '敌方动作（我胜率/应对）'}
              side="enemy"
              rows={model.enemyActions.slice(0, maxRows)}
              empty="暂无预测"
              showDelta={false}
            />
          </div>
          {hasMoreRows && (
            <button
              type="button"
              className="ad-more-btn"
              onClick={() => setShowAllActions((v) => !v)}
            >
              {showAllActions ? '只看前 4 项 ▴' : '展开全部动作 ▾'}
            </button>
          )}
        </>
      )}

      <div className="ad-text" data-testid="advisor_text">
        {props.mode === 'analysis' ? (
          <>
            <div className="ad-line strong">{props.analysis.summary || '暂无局面总结'}</div>
            {props.analysis.reason && <div className="ad-line">{props.analysis.reason}</div>}
            {props.analysis.annotations.slice(0, 2).map((a) => (
              <div className="ad-line dim" key={a}>· {a}</div>
            ))}
          </>
        ) : (
          <>
            {model.briefing.enemyTendencies.slice(0, 2).map((t, i) => (
              <div
                className="ad-tend"
                key={`${t.text}-${i}`}
                title={t.evidence.length > 0 ? `依据：${t.evidence.join(' / ')}` : undefined}
              >
                <span className="ad-dot">·</span>
                <span className="ad-tend-text">{t.text}</span>
              </div>
            ))}
            {model.briefing.risk && (
              <div className="ad-line risk">风险：{model.briefing.risk}</div>
            )}
          </>
        )}
      </div>
    </div>
  );
}

/**
 * RM-LINEUP-007 B：我方剧本计划线（参考线 · 不替你出招）。
 *
 * 信息量约束：默认展开只展示「步骤条 + 当前步一行」；偏离时用同一行替换为偏离文案
 * （不叠加「下一步/说明」等多行）。无剧本/无步骤整块隐藏；解析失败给一行轻提示。
 */
function PlanLineBlock({
  plan,
  replanAdvice,
}: {
  plan: TeamPlanLineView | null;
  replanAdvice?: import('../lib/assistantBattleMirror').PlanReplanAdviceView | null;
}): React.ReactElement | null {
  const [collapsed, setCollapsed] = useState(false);
  if (!plan) return null;
  if (plan.status !== 'ok') {
    return (
      <div
        className="ad-plan ad-plan-invalid"
        data-testid="advisor_plan_line"
        data-state={plan.status}
      >
        <span className="ad-plan-title">剧本计划</span>
        <span className="ad-plan-detail dim">未能载入（格式不符），不影响建议</span>
      </div>
    );
  }
  if (plan.total <= 0 || plan.steps.length === 0) return null;
  const deviation = plan.completed ? null : plan.deviation;
  const stateClass = deviation ? ' deviated' : '';
  return (
    <div
      className={`ad-plan${collapsed ? ' collapsed' : ''}${stateClass}`}
      data-testid="advisor_plan_line"
      data-state={deviation ? 'deviated' : plan.completed ? 'completed' : 'ok'}
    >
      <div className="ad-plan-head">
        <span className="ad-plan-title">剧本计划</span>
        <span className="ad-plan-badge" title="参考线 · 不替你出招">
          参考线 · 不替你出招
        </span>
        <span className="ad-plan-progress">
          {plan.completed ? `已完成 ${plan.total}/${plan.total}` : `${plan.current_index ?? 1}/${plan.total}`}
        </span>
        <button
          type="button"
          className="ad-plan-toggle"
          onClick={() => setCollapsed((v) => !v)}
          aria-expanded={!collapsed}
          data-testid="advisor_plan_toggle"
        >
          {collapsed ? '展开 ▾' : '收起 ▴'}
        </button>
      </div>
      {!collapsed && (
        <>
          <div className="ad-plan-steps">
            {plan.steps.map((step, i) => (
              <React.Fragment key={step.index}>
                {i > 0 && <span className="ad-plan-arrow">→</span>}
                <span className={`ad-plan-step ${step.state}`} title={step.label}>
                  <span className="ad-plan-dot" />
                  {step.label}
                </span>
              </React.Fragment>
            ))}
          </div>
          {deviation ? (
            <div className="ad-plan-detail warn" data-testid="advisor_plan_deviation">
              偏离：计划「{deviation.expected}」，实际「{deviation.actual}」
            </div>
          ) : plan.current_detail ? (
            <div className="ad-plan-detail" data-testid="advisor_plan_detail">
              当前：{plan.current_detail}
            </div>
          ) : null}
          {/* RM-AI-031 呈现路：确定性重规划建议（wasm replanAdvice；建议非动作，不改剧本）。 */}
          {replanAdvice ? (
            <div
              className="ad-plan-detail warn"
              data-testid="advisor_plan_replan_advice"
              data-kind={replanAdvice.kind}
            >
              {replanAdvice.detail}
            </div>
          ) : null}
        </>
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
            <span
              className="ad-rate"
              title={row.visits != null ? `${row.visits} 次模拟` : undefined}
            >
              {(row.winRate * 100).toFixed(0)}%
            </span>
          ) : row.probability != null ? (
            <span className="ad-rate dim">{(row.probability * 100).toFixed(0)}%</span>
          ) : row.visits != null ? (
            // ADR-460 D4.1：样本不足的动作显示访问次数、不显示百分比（可展示性由 Rust 判定）。
            <span className="ad-rate dim" title="样本不足，暂不显示胜率">
              {row.visits} 次
            </span>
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
/**
 * ADR-459 D5：停发原因 → 一句本地化文案（机读码入、人读句出，与 Rust/Android 同义）。
 * 优先级：管线降级（degraded）> 引擎/装配层 unavailableReason > 等待类兜底。
 * 只有「确实没有任何原因」才用兜底句——不得再把五因压成「会话未就绪或已终局」。
 */
function adviceUnavailableText(a: {
  degraded?: boolean;
  degradedReason?: 'misalign' | 'skill_sync' | 'skill_uncalibrated' | null;
  unavailableReason?: string | null;
}): string {
  if (a.degraded) {
    switch (a.degradedReason) {
      case 'skill_sync':
        return '技能面已写回引擎，等待生效（已自动重试）——生效后自动恢复建议';
      case 'skill_uncalibrated':
        return '技能面未校准：引擎尚未确认携带技能，建议停发（协议/带入面到达后恢复）';
      case 'misalign':
      default:
        return '引擎与识别/协议错位，本决策点建议停发——对账恢复后自动续算';
    }
  }
  switch (a.unavailableReason) {
    case 'engine_desync':
      return '引擎与协议回合失同步，本决策点建议停发——对账恢复后自动续算';
    case 'skill_face_uncalibrated':
      return '技能面未校准：引擎尚未确认携带技能，建议停发';
    case 'state_incomplete':
      return '本决策点状态不完整（缺少重锚字段），建议停发——不补齐不推荐';
    case 'decision_point_mismatch':
      return '建议与当前合法动作集不是同一决策点，本轮作废';
    case 'decision_point_unknown':
      return '建议缺决策点坐标，无法校验，本轮不展示';
    case 'capability_unsupported':
      return '当前模式证据不足，军师建议停发';
    default:
      return '等待本回合结果（引擎暂无输出）';
  }
}

export function buildAdvisorPageModel(input: {
  advice: {
    thinking: boolean;
    summary: string;
    bestAction: string;
    /** 2026-12-23 深度档接管：推荐来源（'llm' = LLM 选招写回；缺省 = 引擎）。 */
    pickedBy?: 'engine' | 'llm';
    /** pickedBy='llm' 时的引擎原建议（并列呈现）。 */
    engineBestAction?: string | null;
    engineBestActionId?: string | null;
    /** 2026-12-23（用户预览反馈）：档位随行（主卡顶部小字标，与设置联动只展示）。 */
    advisorMode?: 'local' | 'explain' | 'deep';
    /** 2026-11-01：可空——模型未区分时降级为「—」（不再显示恒 100%）。 */
    myWinRate: number | null;
    myWinRateDelta: number | null;
    actionValues: Array<{
      name: string;
      winRate: number | null;
      delta: number | null;
      actionId: string | null;
      visits: number | null;
      sufficiency: 'insufficient' | 'normal' | 'high_confidence' | null;
    }>;
    /** ADR-460 D4：Rust 呈现判定字段（可选 = 旧装配端缺省；与 OverlayAdvice 同类型）。 */
    bestActionId?: string | null;
    bestActionLabel?: string;
    searchStatus?: 'running' | 'finished';
    sufficiency?: 'insufficient' | 'sufficient' | 'converged' | null;
    recommendationReady?: boolean;
    /** ADR-474 D2：载荷带 `recommendation_ready` 键（旧载荷缺省 = false，保持旧行为）。 */
    readinessKnown?: boolean;
    simulations?: number | null;
    rootVisits?: number | null;
    tieBreakApplied?: boolean;
    tieBreakNote?: string | null;
    minVisitsForRate?: number | null;
    sufficientSims?: number | null;
    /** ADR-206 D4：展示名 → action_id（旧载荷缺省 = 回落 name 前缀）。 */
    actionIds?: Record<string, string>;
    alternatives: Array<{ name: string; winRate: number | null }>;
    enemyPrediction: string;
    tendency: string;
    /** ADR-590：有界剥削/均衡底结构化块（局部入参镜像 OverlayAdvice 可选字段；缺省 = 旧载荷）。 */
    boundedExploit?: OverlayAdvice['boundedExploit'];
    equityFloor?: OverlayAdvice['equityFloor'];
    risk: string;
    annotations: string[];
    state: 'ok' | 'unavailable';
    /** ADR-459 D5：停发原因（机读）——有值时按原因出文案，禁止固定兜底句。 */
    unavailableReason?:
      | 'skill_face_uncalibrated'
      | 'engine_desync'
      | 'state_incomplete'
      | 'decision_point_mismatch'
      | 'decision_point_unknown'
      | 'capability_unsupported'
      | null;
    /** ADR-459 D5：管线级降级（视觉错位 / 技能面未落地）——与 unavailableReason 二选一呈现。 */
    degraded?: boolean;
    degradedReason?: 'misalign' | 'skill_sync' | 'skill_uncalibrated' | null;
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
  // ADR-474 D2：未就绪不发布动作名。新载荷判未就绪 ⇒ null（显示推演中）；旧载荷
  // 没有就绪键 ⇒ 保持旧行为（返回名字）。三处消费（结论句 / 置顶推荐行 / 回落单行）
  // 统一走该分流，禁止各自再拼 `bestActionLabel || bestAction`。
  const readyActionName = adviceBestActionName({
    readinessKnown: a.readinessKnown === true,
    recommendationReady: a.recommendationReady === true,
    bestAction: a.bestAction,
    bestActionLabel: a.bestActionLabel ?? '',
  });
  const actionPending = a.readinessKnown === true && readyActionName == null;
  /**
   * ★ 2026-12-02（用户「AI 还是不行」——面板只有空列，看不出为什么）：
   * `state=unavailable`（失同步停发 / 无合法动作 / 会话未就绪）时**不再伪造空标签行**
   * （旧实现回落 `bestAction=''` ⇒ 我方动作列出现一条空白项）；真实原因由结论句承载
   * （`summary` 由引擎/停发载荷给出，如「引擎与协议回合失同步…本局军师停发」）。
   */
  const unavailable = a.state === 'unavailable';
  const mappedRows: AdvisorActionRow[] = (!unavailable && a.actionValues.length > 0
    ? a.actionValues.map((v) => ({
        // 主键 = action_id（Rust 行级 action_id 优先；再回落引擎 action_ids 映射）。
        // 旧引擎产物缺表 → `name:` 前缀回落，避免与 E4 的 action_id 空间混用。
        actionId: v.actionId ?? a.actionIds?.[v.name] ?? `name:${v.name}`,
        label: v.name,
        winRate: v.winRate,
        deltaVsBaseline: v.delta ?? undefined,
        visits: v.visits ?? undefined,
        estimated: false,
      }))
    : !unavailable && readyActionName
      ? [
          {
            actionId:
              a.bestActionId ??
              a.actionIds?.[a.bestAction] ??
              `name:${a.bestAction}`,
            label: readyActionName,
            winRate: a.myWinRate,
            deltaVsBaseline: a.myWinRateDelta ?? undefined,
            estimated: false,
          },
        ]
      : []
  );
  // ADR-460 D4.3：平局裁决可能让「推荐动作」不是动作表第一行（最高 Q 是换人时改选同档
  // 非换人）。主卡标题取第一行，所以把推荐行置顶；其余行保持 Rust 给出的 Q 降序，不重排。
  // ADR-474 D2：未就绪（adviceBestActionName = null）按「无推荐」处理 = 与「无 bestActionId」同分支。
  const recommendedIdx =
    readyActionName && a.bestActionId
      ? mappedRows.findIndex((r) => r.actionId === a.bestActionId)
      : -1;
  const myRows: AdvisorActionRow[] =
    recommendedIdx > 0
      ? [mappedRows[recommendedIdx], ...mappedRows.filter((_, i) => i !== recommendedIdx)]
      : mappedRows;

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

  // 推荐动作的胜率 / 进度文本：百分比 / 推演中（N 次） / —（样本不足 N 次）（Rust 判定驱动）。
  const rateText = adviceRateText(a);
  const conclusion =
    a.state === 'unavailable'
      // ★ ADR-459 D5：停发必须给**真实原因**（引擎载荷 summary 优先；其次按机读 reason
      // 映射；都缺才用等待类兜底）。旧实现恒写「会话未就绪或已终局」把五因压成一句。
      ? (a.summary || adviceUnavailableText(a))
      : actionPending
        // ADR-474 D2：未就绪不发布推荐动作名（那只是占位首选，随后会被换掉 ⇒「推荐乱跳」）。
        ? i18n.t('win_overlay_advice_pending_conclusion', { sims: a.simulations ?? '-' })
        : readyActionName
          ? `本回合：${readyActionName}（胜率 ${rateText}${
              a.myWinRateDelta != null
                ? `，${a.myWinRateDelta >= 0 ? '+' : ''}${(a.myWinRateDelta * 100).toFixed(1)}pp`
                : ''
            }${a.myWinRate != null ? `，${adviceSampleLabel(a.sufficiency)}` : ''}${
              a.tieBreakApplied ? `；${a.tieBreakNote || '平局改选非换人动作'}` : ''
            }）`
          : '暂无引擎建议（等待本回合搜索完成）';

  const tendencies: AdvisorPageModel['briefing']['enemyTendencies'] = [];
  // ADR-460 D4.3：平局改选生效时给一行说明（主卡动作 ≠ 价值表首行，不说明会被读成错位）。
  if (a.tieBreakApplied) {
    tendencies.push({
      text: a.tieBreakNote || '平局改选非换人动作',
      evidence: ['引擎：平局裁决'],
    });
  }
  if (a.enemyPrediction) {
    tendencies.push({ text: `预测：${a.enemyPrediction}`, evidence: ['模型输出：敌方动作概率'] });
  }
  // ADR-590：对手倾向有界剥削——只在门控放行（偏移已生效）时占一行；观测不足/预算
  // 压死时不占版面（避免前 3 回合常态噪音；契约块已结构化落盘供对账）。
  // 用户口径（2026-12-31）：UI 不暴露内部参数（三轴百分比/强度/预算），只给一句
  // 白话主轴判定——技术细节进 evidence 悬停提示，数据本身在 bounded_exploit 契约块。
  if (a.boundedExploit?.gateStatus === 'gate_open') {
    const be = a.boundedExploit;
    const axisLabel =
      be.pivotAxis >= be.aggressiveAxis && be.pivotAxis >= be.conservativeAxis
        ? '换人'
        : be.aggressiveAxis >= be.conservativeAxis
          ? '激进'
          : '保守';
    tendencies.push({
      text: `对面打法偏${axisLabel}，建议已针对性调整`,
      evidence: ['引擎：有界剥削（预算刹车+置信门控，识别=倾向后验派生）'],
    });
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
    // ADR-474 D2：未就绪标志透出（主卡标题 / 胜率位据此不发布占位首选）。
    actionPending,
    // 2026-12-23 深度档接管：来源标注 + 引擎建议并列（缺省 = 纯引擎，行为不变）。
    pickedBy: a.pickedBy ?? 'engine',
    enginePickLabel:
      a.pickedBy === 'llm' ? a.engineBestAction || a.engineBestActionId || null : null,
    // 2026-12-23（用户预览反馈）：档位标（与设置联动只展示；缺省不显示）。
    ...(a.advisorMode ? { advisorModeTag: a.advisorMode } : {}),
    briefing: {
      conclusion,
      // ADR-590：剥削/均衡底读数行生效时倾向区 +1 行（3→4；行数上限只在此一处）。
      enemyTendencies: tendencies.slice(0, 4),
      risk: a.risk || undefined,
    },
    mode: 'command',
    explainAvailable: input.explainAvailable === true,
    // ADR-460 D4：主卡胜率位的文本（百分比 / 推演中（N 次） / —（样本不足 N 次））。
    // 挂载口径与其余三处消费一致（readyActionName 门；ADR-474 复核：旧 bestAction 门与
    // 路由器口径分叉是低危不一致债，顺手统一）。
    ...(a.state === 'ok' && readyActionName ? { rateText } : {}),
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
