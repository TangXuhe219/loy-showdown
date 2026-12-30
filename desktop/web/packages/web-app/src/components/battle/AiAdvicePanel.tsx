/**
 * AI 军师结构化面板（对齐 Flutter BattleAdvicePanel 模块形态 · 手动对局助手专用，2026-09-03）
 *
 * 实际实现效果：
 * - 模块化展示真实可得数据，不编造百分比：
 *   ① 局面总结（回合 + 双方存活/血量等真实状态）
 *   ② 我方建议（会话态 MCTS 返回的推荐动作 + 胜率徽标 + 定性理由）
 *   ③ 操作胜率表（真实 MCTS：每动作胜率 + GTO 频率=visits 占比）
 *   ④ 备选方案（真实可枚举：其他可用技能 / 健康替补）
 *   ⑤ 风险提示（真实规则触发的提醒，如血量<30%）
 *   ⑥ 敌方预测（真实：敌侧 MCTS visits 占比 Top-3 + 威胁徽标 + 置信度）
 *   ⑦ 博弈倾向（真实：本局敌方实际动作 5 风格贝叶斯后验 + 置信 + 应对建议）
 * - 概率类模块（胜率/敌方预测/博弈倾向）全部来自引擎真实导出（searchActionStats /
 *   battleEnemyModelSummary / battleEnemyPredictionSummary），无占位编造。
 * - **胜率按样本闸显示**（ADR-460 D4，2026-12-07）：动作胜率取 Rust 闸门后的值——
 *   访问数不足时 Rust 给 null，本面板显示「样本不足 N 次」，不显示百分比，也不补 0。
 *   1~9 次访问得出的 0% / 50% / 100% 是噪声，不再当胜率展示。
 * - 入口仅存在于战斗助手进入的手动对局（?assistant=1）；普通 AI 对战不展示
 *   （产品裁定：AI 军师只属于手动对局助手）。
 *
 * ✅ 符合 L1-003（纯展示）、L2-011（结构化避免伪数据）
 */
import { useTranslation } from 'react-i18next';
import { colors, Modal, battleState, borderRadius } from '@loyshowdown/shared-ui';
import type { SkillDamagePreviewItem } from '../../wasm/battleCore';
import { adviceRateLabel } from '../../pages/selfCombatAdvice';

export interface AiAdvice {
  /** 局面总结（真实状态文本） */
  summary: string;
  /** 推荐动作（真实引擎结果文本） */
  recommendation: string;
  /** 推荐动作胜率（Rust 闸门后的值，0~1；样本不足或无统计时缺省） */
  recommendationWinRate?: number;
  /** 推荐动作的搜索访问次数（胜率缺省时面板显示「样本不足 N 次」） */
  recommendationVisits?: number;
  /** 推荐理由（定性） */
  reason: string;
  /** 备选方案（真实可枚举列表） */
  alternatives: string[];
  /** 操作胜率表（真实 MCTS：动作文本 / 胜率（样本不足为 null）/ 访问次数 / GTO 频率=visits 占比） */
  actionRows?: Array<{ text: string; winRate: number | null; visits: number; gto: number }>;
  /** 风险提示（真实规则提醒） */
  risks: string[];
  /** 建议基于的回合 */
  turn: number;
  /** 敌方预测（真实：敌侧 MCTS visits 占比 Top-3 + 威胁；无数据为 null） */
  enemyPrediction?: EnemyPredictionSection | null;
  /** 博弈倾向（真实：本局敌方实际动作贝叶斯后验；尚未观测到敌方动作时为 null） */
  enemyTendency?: EnemyTendencySection | null;
  /**
   * ADR-590：对手倾向有界剥削读数（`bounded_exploit/v1`；enemy_model_summary additive
   * 键，会话默认开；旧产物/关闭时缺省）。三轴 = EnemyModel 5 风格后验派生投影；
   * gate=open 表示根层针对偏移已生效（λ>0，预算刹车 exploitability≤ε + 置信门控双保险）。
   */
  boundedExploit?: BoundedExploitSection | null;
}

/** 对手倾向有界剥削读数（三轴聚合 + 门控/预算读数；识别单源 = EnemyModel 后验）。 */
export interface BoundedExploitSection {
  lambda: number;
  budget: number;
  confidence: number;
  nSamples: number;
  gateStatus: 'gate_open' | 'gate_closed';
  gateReason: string;
  aggressiveAxis: number;
  conservativeAxis: number;
  pivotAxis: number;
  switchRate: number;
  observedTurns: number;
}

/** 敌方预测单条（威胁等级对齐 Flutter _assessThreat：克制>=2 高 / >1 中 / 换人 中 / 其他 低）。 */
export interface EnemyPredictionRow {
  name: string;
  probability: number;
  threat: 'low' | 'medium' | 'high';
}

/** 敌方预测模块数据（置信 = topProb×0.7 + min(visits/800,1)×0.3，对齐 Flutter）。 */
export interface EnemyPredictionSection {
  predictions: EnemyPredictionRow[];
  confidence: number;
}

/** 博弈倾向模块数据（主/次风格 + 概率 + 置信 + 建议；对齐 Flutter TendencyAnalysis）。 */
export interface EnemyTendencySection {
  primary: string;
  primaryProbability: number;
  secondary: string;
  secondaryProbability: number;
  confidenceKey: 'low' | 'medium' | 'high';
  confidenceLabel: string;
  suggestion: string;
}

/** 胜率颜色（对齐 Flutter：>=60% 绿 / 40-60% 橙 / <40% 红）。三档色来源：tokens.json v1.8 battleState。 */
function winRateColor(w: number): string {
  if (w >= 0.6) return battleState.positive;
  if (w >= 0.4) return battleState.warn;
  return battleState.danger;
}

/** 威胁等级颜色（对齐 Flutter：低灰 / 中橙 / 高红）。 */
function threatColor(t: EnemyPredictionRow['threat']): string {
  if (t === 'high') return battleState.danger;
  if (t === 'medium') return battleState.warn;
  return '#9e9e9e';
}

/** 威胁等级 → i18n 键（高/中/低，展示层消费；引擎数据为英文枚举） */
const THREAT_LABEL_KEY: Record<EnemyPredictionRow['threat'], string> = {
  high: 'ai_advice_threat_high',
  medium: 'ai_advice_threat_medium',
  low: 'ai_advice_threat_low',
};

/** 置信徽标颜色（对齐 Flutter：低灰 / 中橙 / 高绿）。 */
function confColor(c: EnemyTendencySection['confidenceKey']): string {
  if (c === 'high') return battleState.positive;
  if (c === 'medium') return battleState.warn;
  return '#9e9e9e';
}

function SectionCard({
  icon,
  title,
  color,
  trailing,
  children,
}: {
  icon: string;
  title: string;
  color: string;
  trailing?: React.ReactNode;
  children: React.ReactNode;
}) {
  return (
    <div style={{ padding: '8px 10px', borderRadius: borderRadius.r10, background: colors.surfaceSecondary, border: `1px solid ${colors.border}` }}>
      <div style={{ display: 'flex', alignItems: 'center', gap: 6, marginBottom: 4 }}>
        <span style={{ fontSize: 13 }}>{icon}</span>
        <span style={{ fontSize: 12, fontWeight: 700, color }}>{title}</span>
        {trailing && <span style={{ marginLeft: 'auto' }}>{trailing}</span>}
      </div>
      {children}
    </div>
  );
}

export function AiAdvicePanel({
  open,
  onClose,
  advice,
  damagePreview,
  speedLine,
  extra,
}: {
  open: boolean;
  onClose: () => void;
  advice: AiAdvice | null;
  /** ADR-073 批2：逐技能伤害预估（会话态引擎预览；受击方配置未知时为 IV×性格全枚举区间） */
  damagePreview?: SkillDamagePreviewItem[];
  /** ADR-073 批4：回合中速度线图节点（我方确定值 + 敌方图鉴理论区间） */
  speedLine?: React.ReactNode;
  /** ADR-073 批3：面板底部扩展区（LLM 讲解/深度档） */
  extra?: React.ReactNode;
}) {
  const { t } = useTranslation();
  return (
    <Modal open={open} onClose={onClose} title={t('ai_advice_title')} maxWidth={500}>
      {advice && (
        <div style={{ display: 'flex', flexDirection: 'column', gap: 8, maxHeight: '70vh', overflow: 'auto' }}>
          {/* 2026-10-18 Beta：军师建议仅供参考 */}
          <div style={{ fontSize: 11, fontWeight: 700, color: colors.warning }}>
            {t('win_overlay_advice_beta')}
          </div>
          <SectionCard icon="ℹ️" title={t('ai_advice_summary', { turn: advice.turn })} color={colors.primary}>
            <div style={{ fontSize: 12, color: colors.text, lineHeight: 1.6 }}>{advice.summary}</div>
          </SectionCard>
          <SectionCard icon="💡" title={t('ai_advice_recommendation')} color={colors.primary}>
            <div style={{ display: 'flex', alignItems: 'center', gap: 8, marginBottom: 2 }}>
              <div style={{ fontSize: 13, fontWeight: 600, color: colors.text }}>{advice.recommendation}</div>
              {advice.recommendationWinRate != null && (
                <span
                  data-testid="ai_advice_recommendation_win_rate"
                  style={{
                    fontSize: 12,
                    fontWeight: 700,
                    color: winRateColor(advice.recommendationWinRate),
                    background: `${winRateColor(advice.recommendationWinRate)}22`,
                    borderRadius: borderRadius.r6,
                    padding: '0 6px',
                    lineHeight: '18px',
                    flexShrink: 0,
                  }}
                >
                  {Math.round(advice.recommendationWinRate * 100)}%
                </span>
              )}
              {advice.recommendationWinRate == null && advice.recommendationVisits != null && (
                <span
                  data-testid="ai_advice_recommendation_sample_insufficient"
                  style={{
                    fontSize: 12,
                    fontWeight: 600,
                    color: colors.textSecondary,
                    borderRadius: borderRadius.r6,
                    padding: '0 6px',
                    lineHeight: '18px',
                    flexShrink: 0,
                  }}
                >
                  {t('ai_advice_sample_insufficient', { n: advice.recommendationVisits })}
                </span>
              )}
            </div>
            <div style={{ fontSize: 12, color: colors.textSecondary, lineHeight: 1.6 }}>{advice.reason}</div>
          </SectionCard>
          {advice.actionRows && advice.actionRows.length > 1 && (
            <SectionCard icon="📊" title={t('ai_advice_action_winrate')} color={colors.primary}>
              <div style={{ display: 'flex', flexDirection: 'column', gap: 2 }}>
                {advice.actionRows.map((r, i) => (
                  <div key={i} style={{ display: 'flex', alignItems: 'center', gap: 6, fontSize: 12 }}>
                    <span style={{ flex: 1, color: colors.textSecondary, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                      {r.text}
                    </span>
                    <span
                      data-testid={r.winRate != null ? 'ai_advice_row_win_rate' : 'ai_advice_row_sample_insufficient'}
                      style={{ minWidth: 46, flexShrink: 0, fontWeight: 600, color: r.winRate != null ? winRateColor(r.winRate) : colors.textTertiary, textAlign: 'right' }}
                    >
                      {adviceRateLabel(r, t('ai_advice_sample_insufficient', { n: r.visits }))}
                    </span>
                    <span style={{ width: 54, color: colors.textTertiary, textAlign: 'right' }}>{t('ai_advice_gto', { value: Math.round(r.gto * 100) })}</span>
                  </div>
                ))}
              </div>
            </SectionCard>
          )}
          {/* 伤害预估（ADR-073 批2）：会话态引擎预览，数值单一真相源 = Rust calculate_skill_damage；
              受击方配置未知 → 区间为 IV×性格全枚举聚合（敌方未知口径的诚实呈现，禁止只给单点假装确定） */}
          {damagePreview && damagePreview.length > 0 && (
            <SectionCard icon="💥" title={t('ai_advice_damage_preview')} color={colors.primary}>
              <div style={{ fontSize: 11, color: colors.textTertiary, marginBottom: 4 }}>{t('ai_advice_damage_preview_hint')}</div>
              <div style={{ display: 'flex', flexDirection: 'column', gap: 2 }}>
                {damagePreview.map((d) => (
                  <div key={d.index} style={{ display: 'flex', alignItems: 'center', gap: 6, fontSize: 12 }}>
                    <span style={{ flex: 1, color: colors.text, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                      {d.is_choice_skill ? `✦ ${d.name}` : d.name}
                    </span>
                    <span style={{ color: colors.textTertiary, fontSize: 11 }}>
                      {t('ai_advice_damage_power', { power: d.power })}
                    </span>
                    <span style={{ width: 84, fontWeight: 600, color: colors.primary, textAlign: 'right' }}>
                      {d.hp_percent_min === d.hp_percent_max
                        ? `${d.hp_percent_max}%`
                        : `${d.hp_percent_min}~${d.hp_percent_max}%`}
                    </span>
                  </div>
                ))}
              </div>
            </SectionCard>
          )}
          {advice.alternatives.length > 0 && (
            <SectionCard icon="↔️" title={t('ai_advice_alternatives')} color={colors.textSecondary}>
              <div style={{ display: 'flex', flexDirection: 'column', gap: 2 }}>
                {advice.alternatives.map((a, i) => (
                  <div key={i} style={{ fontSize: 12, color: colors.textSecondary, lineHeight: 1.5 }}>
                    · {a}
                  </div>
                ))}
              </div>
            </SectionCard>
          )}
          {advice.risks.length > 0 && (
            <SectionCard icon="⚠️" title={t('ai_advice_risks')} color={battleState.danger}>
              <div style={{ display: 'flex', flexDirection: 'column', gap: 2 }}>
                {advice.risks.map((r, i) => (
                  <div key={i} style={{ fontSize: 12, color: battleState.danger, lineHeight: 1.5 }}>
                    · {r}
                  </div>
                ))}
              </div>
            </SectionCard>
          )}
          {/* 敌方预测（真实：敌侧 MCTS visits 占比 Top-3；无数据/数据不足 → 占位文案） */}
          <SectionCard
            icon="👁"
            title={t('ai_advice_enemy_prediction')}
            color={colors.primary}
            trailing={
              advice.enemyPrediction ? (
                <span style={{ fontSize: 11, color: colors.textTertiary }}>{t('ai_advice_confidence_value', { value: Math.round(advice.enemyPrediction.confidence * 100) })}</span>
              ) : undefined
            }
          >
            {!advice.enemyPrediction || advice.enemyPrediction.predictions.length === 0 ? (
              <div style={{ fontSize: 12, color: colors.textTertiary }}>{t('ai_advice_no_prediction')}</div>
            ) : (
              <div style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
                {advice.enemyPrediction.predictions.map((p, i) => (
                  <div key={i} style={{ display: 'flex', alignItems: 'center', gap: 6, fontSize: 12 }}>
                    <span
                      style={{
                        width: 18,
                        height: 18,
                        flexShrink: 0,
                        display: 'inline-flex',
                        alignItems: 'center',
                        justifyContent: 'center',
                        borderRadius: borderRadius.sm,
                        fontSize: 10,
                        fontWeight: 700,
                        color: threatColor(p.threat),
                        background: `${threatColor(p.threat)}26`,
                      }}
                    >
                      {t(THREAT_LABEL_KEY[p.threat])}
                    </span>
                    <span style={{ flex: 1, color: colors.text, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                      {p.name}
                    </span>
                    <span style={{ fontWeight: 600, color: colors.textSecondary }}>{Math.round(p.probability * 100)}%</span>
                  </div>
                ))}
              </div>
            )}
          </SectionCard>
          {/* 博弈倾向（真实：本局敌方实际动作贝叶斯后验；未观测到敌方动作 → 占位） */}
          <SectionCard
            icon="🧠"
            title={t('ai_advice_tendency')}
            color={colors.primary}
            trailing={
              advice.enemyTendency ? (
                <span
                  style={{
                    fontSize: 10,
                    fontWeight: 700,
                    color: confColor(advice.enemyTendency.confidenceKey),
                    background: `${confColor(advice.enemyTendency.confidenceKey)}22`,
                    borderRadius: borderRadius.sm,
                    padding: '1px 6px',
                    lineHeight: '16px',
                  }}
                >
                  {t('ai_advice_confidence_label', { label: advice.enemyTendency.confidenceLabel })}
                </span>
              ) : undefined
            }
          >
            {!advice.enemyTendency ? (
              <div style={{ fontSize: 12, color: colors.textTertiary }}>{t('ai_advice_no_tendency')}</div>
            ) : (
              <div style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
                <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6 }}>
                  <span
                    style={{
                      fontSize: 11,
                      fontWeight: 700,
                      color: colors.primary,
                      background: `${colors.primary}1f`,
                      borderRadius: borderRadius.r10,
                      padding: '2px 10px',
                      border: `1px solid ${colors.primary}4d`,
                    }}
                  >
                    {advice.enemyTendency.primary} {Math.round(advice.enemyTendency.primaryProbability * 100)}%
                  </span>
                  <span
                    style={{
                      fontSize: 11,
                      color: '#757575',
                      background: 'rgba(128,128,128,0.1)', /* @theme-fixed: 图表中性灰（数据可视化，不随主题） */
                      borderRadius: borderRadius.r10,
                      padding: '2px 10px',
                    }}
                  >
                    {advice.enemyTendency.secondary} {Math.round(advice.enemyTendency.secondaryProbability * 100)}%
                  </span>
                </div>
                <div style={{ fontSize: 12, color: colors.textSecondary, lineHeight: 1.6 }}>
                  {advice.enemyTendency.suggestion}
                </div>
                {/* ADR-590：有界剥削读数——只在门控放行（偏移生效）时占一行；观测不足
                    /预算压死时不占版面（契约块数据在 JSON 供对账，避免常态噪音）。
                    用户口径（2026-12-31）：UI 只给白话主轴判定，不暴露内部参数。 */}
                {advice.boundedExploit?.gateStatus === 'gate_open' && (() => {
                  const be = advice.boundedExploit;
                  const axisKey =
                    be.pivotAxis >= be.aggressiveAxis && be.pivotAxis >= be.conservativeAxis
                      ? 'pivot'
                      : be.aggressiveAxis >= be.conservativeAxis
                        ? 'aggressive'
                        : 'conservative';
                  return (
                    <div style={{ fontSize: 11, color: colors.textTertiary, lineHeight: 1.5 }}>
                      {t('ai_advice_bounded_exploit_active', { axis: t(`ai_advice_axis_${axisKey}`) })}
                    </div>
                  );
                })()}
              </div>
            )}
          </SectionCard>
          {/* 速度线（ADR-073 批4）：由调用方按当前会话注入（我方确定值 + 敌方图鉴理论区间） */}
          {speedLine && (
            <SectionCard icon="⚡" title={t('ai_advice_speed_line')} color={colors.primary}>
              {speedLine}
            </SectionCard>
          )}
          {/* 扩展区（ADR-073 批3）：LLM 讲解 / 深度档接线 */}
          {extra}
        </div>
      )}
    </Modal>
  );
}
