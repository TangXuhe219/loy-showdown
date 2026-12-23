/**
 * AI 反制推荐卡（ADR-060 v2.0 · AD-12 · 推荐入口合并的唯一形态）
 *
 * 用户裁定（2026-09-24）：「ai完善应该和智能推荐拦截倾泻的合并，同时只推荐一个精灵，
 * 而且个体性格技能都需要配好，并且需要理由」——本卡 = 合并后的唯一推荐入口：
 * 唯一一只精灵 + 威胁感知配装（技能已选好）+ 物魔方向（性格/个体/血脉由采纳链按方向配置）
 * + 伤害实证明细（对每只威胁确1/确2、能接几发——damage_core 权威公式；我方 60 级
 *   个体0 保守基准，对方按参考档常见配装〔ADR-093 二批〕）。
 *
 * ADR-092（2026-10-07 用户裁定「先做 B+A」）新增两块：
 * - B 口径透明化：实证表「对方技」逐行标口径戳——实战主流携带（v2.1 pet-builds 链命中）
 *   / PVP 使用率参考（ADR-093 wiki 培养参考中间层）/ 图鉴最高威力 worst-case
 *   （缺实战与参考数据的静默回退显性化，L1-19）；
 * - A 解说层：「AI 解读」按钮——引擎事实（实证 + 口径戳）喂 LLM 直答链（服务端
 *   advisor_explain 模式：跳意图链/提案链），只解读不提案、数字全引擎出（F8）。
 *
 * 数据 = wasm suggest_counter_pick_v2（TeamEditPage 装配输入并计算），本组件仅渲染（L1-003）。
 */
import { useState } from 'react';
import { colors, spacing, tint, HarmonyCard, borderRadius } from '@loyshowdown/shared-ui';
import { useTranslation } from 'react-i18next';
import type { CounterPickV2Op } from '../../wasm/teamAdvisor';
import type { CounterCommentary } from '../../stores/counterCommentaryStore';
import type { ThreatBuildSource } from '../../core/counterCommentary';
import { stripProposalBlocks } from '../../utils/proposalFence';
import { aiErrorTextKey } from '../aiAssistant/aiErrorText';
import LlmModelPicker from '../aiAssistant/LlmModelPicker';
import { useFeatureLlm } from '../aiAssistant/useFeatureLlm';
import { SourceKindBadge, defaultSourceTitle } from '../SourceKindBadge';

export interface CounterPickCardProps {
  op: CounterPickV2Op | null;
  /** 威胁精灵技能属性（evidence 渲染克制色时可用；缺省中性渲染） */
  onAdopt: () => void;
  onRotate: () => void;
  busy?: boolean;
  /** B 批：威胁名 → 技能口径戳（缺省整表按〔假设〕渲染） */
  threatBuilds?: Record<string, ThreatBuildSource>;
  /** A 批：AI 解读状态（页面经 store 持有；null = 未发起） */
  commentary?: CounterCommentary | null;
  onAskCommentary?: () => void;
  onStopCommentary?: () => void;
}

/** 对方技口径徽章（ADR-093 三档：〔实战〕主色 / 〔参考〕warning / 〔假设〕中性；
 *  title 承载携带率明细与近似口径声明）。
 *  2026-10-15（ADR-124 P4）：渲染体收敛至公共件 `components/SourceKindBadge`
 *  （图鉴实战数据 wiki 兜底块为第二消费点，L2-011 禁复制）。 */
function SourceBadge({ source }: { source: ThreatBuildSource | undefined }) {
  const kind = source?.source === 'live' ? 'live' : source?.source === 'wiki' ? 'wiki' : 'dex';
  const title =
    kind === 'live'
      ? `实战主流携带率 ${Math.round((source?.share ?? 0) * 100)}%（${source?.usageCount ?? 0} 场实战）`
      : defaultSourceTitle(kind);
  return <SourceKindBadge kind={kind} title={title} />;
}

export function CounterPickCard({
  op,
  onAdopt,
  onRotate,
  busy,
  threatBuilds,
  commentary,
  onAskCommentary,
  onStopCommentary,
}: CounterPickCardProps) {
  const { t } = useTranslation();
  const [showEvidence, setShowEvidence] = useState(false);
  // 反制推荐解读 = 独立对话位：模型 / 思考档按 counter_commentary 功能持久化
  const llm = useFeatureLlm('counter_commentary');
  if (!op) {
    return (
      <HarmonyCard style={{ marginBottom: spacing.md }}>
        <div style={{ padding: spacing.lg, textAlign: 'center', fontSize: 13, color: colors.textTertiary }}>
          {t('counter_pick_none')}
        </div>
      </HarmonyCard>
    );
  }
  const magical = op.direction === 'magical';
  return (
    <HarmonyCard style={{ marginBottom: spacing.md }}>
      <div data-testid="counter_pick_card" style={{ padding: spacing.md }}>
        {/* 头行：标题 + 方向徽章 */}
        <div style={{ display: 'flex', alignItems: 'center', gap: 8, marginBottom: spacing.sm }}>
          <span style={{ fontSize: 15, fontWeight: 700, color: colors.text }}>{t('counter_pick_title')}</span>
          <span
            style={{
              fontSize: 11, padding: '2px 8px', borderRadius: borderRadius.round, fontWeight: 600,
              background: tint(magical ? colors.primary : colors.accent, 14),
              color: magical ? colors.primary : colors.accent,
            }}
          >
            {magical ? t('counter_pick_direction_magical') : t('counter_pick_direction_physical')}
          </span>
          <span style={{ marginLeft: 'auto', fontSize: 11, color: colors.textTertiary }}>
            {t('counter_pick_evidence')} · 60级
          </span>
        </div>

        {/* 精灵名 + 分 */}
        <div style={{ display: 'flex', alignItems: 'baseline', gap: 8, marginBottom: 6 }}>
          <span style={{ fontSize: 16, fontWeight: 700, color: colors.primary }}>{op.pet_name}</span>
          <span style={{ fontSize: 12, color: colors.textTertiary }}>实证分 {op.score.toFixed(1)}</span>
        </div>

        {/* 配装 */}
        <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap', marginBottom: 6 }}>
          <span style={{ fontSize: 12, color: colors.textSecondary }}>{t('counter_pick_loadout')}:</span>
          {op.skills.map((name) => (
            <span
              key={name}
              style={{
                fontSize: 12, padding: '3px 8px', borderRadius: borderRadius.r6,
                background: colors.surfaceSecondary, color: colors.text,
              }}
            >
              {name}
            </span>
          ))}
        </div>

        {/* 理由（确N / 接N发人话） */}
        <div style={{ display: 'flex', flexDirection: 'column', gap: 3, marginBottom: 6 }}>
          {op.reasons.map((r) => (
            <span key={r} style={{ fontSize: 12, color: colors.textSecondary }}>· {r}</span>
          ))}
        </div>

        {/* AI 解读（A 批 · LLM 解说层）：引擎事实为唯一数值来源，LLM 只做解读与风险提示（F8）。
            服务端 advisor_explain 直答模式：跳意图链与提案链——解读不产提案卡。 */}
        <div style={{ marginBottom: 8, display: 'flex', flexDirection: 'column', gap: spacing.xs }}>
          <LlmModelPicker
            profiles={llm.profiles}
            profileId={llm.profileId}
            thinkingLevel={llm.thinkingLevel}
            onSelectProfile={llm.setProfile}
            onSelectThinking={llm.setThinkingLevel}
            disabled={busy || commentary?.status === 'streaming'}
            testId="counter_commentary_model_picker"
          />
          {!commentary ? (
            <button
              type="button"
              data-testid="counter_commentary_ask"
              disabled={busy}
              onClick={onAskCommentary}
              style={{
                border: `1px solid ${tint(colors.primary, 40)}`, background: tint(colors.primary, 8),
                cursor: busy ? 'default' : 'pointer', padding: '3px 10px', borderRadius: borderRadius.round,
                fontSize: 12, color: colors.primary, fontWeight: 600,
              }}
            >
              ✦ {t('counter_pick_commentary_ask')}
            </button>
          ) : (
            <div
              data-testid="counter_commentary"
              style={{
                border: `1px solid ${colors.border}`, borderRadius: borderRadius.r10,
                padding: '8px 10px', background: colors.surfaceSecondary,
              }}
            >
              <div style={{ display: 'flex', alignItems: 'center', gap: 6, marginBottom: 4 }}>
                <span style={{ fontSize: 11, fontWeight: 700, color: colors.primary }}>
                  ✦ {t('counter_pick_commentary_ask')}
                </span>
                <span style={{ fontSize: 10, color: colors.textTertiary }}>
                  {t('counter_pick_commentary_basis')}
                </span>
                {commentary.status === 'streaming' ? (
                  <button
                    type="button"
                    data-testid="counter_commentary_stop"
                    onClick={onStopCommentary}
                    style={{ marginLeft: 'auto', border: 'none', background: 'transparent', cursor: 'pointer', fontSize: 11, color: colors.textSecondary }}
                  >
                    {t('counter_pick_commentary_stop')}
                  </button>
                ) : (
                  <button
                    type="button"
                    data-testid="counter_commentary_retry"
                    onClick={onAskCommentary}
                    style={{ marginLeft: 'auto', border: 'none', background: 'transparent', cursor: 'pointer', fontSize: 11, color: colors.primary }}
                  >
                    {t('counter_pick_commentary_retry')}
                  </button>
                )}
              </div>
              {commentary.status === 'error' ? (
                <span data-testid="counter_commentary_error" style={{ fontSize: 12, color: colors.error }}>
                  {t(aiErrorTextKey(commentary.errorCode ?? 'unknown'))}
                </span>
              ) : (
                <span
                  style={{
                    fontSize: 12, lineHeight: 1.7, color: colors.text,
                    whiteSpace: 'pre-wrap', wordBreak: 'break-word', display: 'block',
                  }}
                >
                  {/* 防御性剥提案围栏（对齐悬浮球）：question 已禁提案，模型违令时围栏不进面板 */}
                  {stripProposalBlocks(commentary.content) || (commentary.status === 'streaming' ? t('counter_pick_commentary_loading') : '')}
                </span>
              )}
            </div>
          )}
        </div>

        {/* 实证明细（可展开） */}
        <button
          type="button"
          onClick={() => setShowEvidence((v) => !v)}
          style={{
            border: 'none', background: 'transparent', cursor: 'pointer', padding: 0,
            fontSize: 12, color: colors.primary, marginBottom: showEvidence ? 6 : 10,
          }}
        >
          {showEvidence ? '▾ ' : '▸ '}{t('counter_pick_evidence')}
        </button>
        {showEvidence && (
          <>
            <table data-testid="counter_pick_evidence" style={{ width: '100%', borderCollapse: 'collapse', fontSize: 12, marginBottom: 4 }}>
              <thead>
                <tr style={{ color: colors.textTertiary, fontSize: 11 }}>
                  <th style={{ textAlign: 'left', padding: '4px 6px' }}>威胁</th>
                  <th style={{ textAlign: 'left', padding: '4px 6px' }}>我方技</th>
                  <th style={{ textAlign: 'right', padding: '4px 6px' }}>期望伤害</th>
                  <th style={{ textAlign: 'right', padding: '4px 6px' }}>击杀</th>
                  <th style={{ textAlign: 'right', padding: '4px 6px' }}>对方技</th>
                  <th style={{ textAlign: 'right', padding: '4px 6px' }}>承受</th>
                </tr>
              </thead>
              <tbody>
                {op.evidence.map((e) => (
                  <tr key={e.threat} style={{ borderTop: `1px solid ${colors.border}` }}>
                    <td style={{ padding: '4px 6px', fontWeight: 600, color: colors.text }}>{e.threat}</td>
                    <td style={{ padding: '4px 6px', color: colors.textSecondary }}>{e.our_skill}</td>
                    <td style={{ padding: '4px 6px', textAlign: 'right', color: colors.text }}>
                      {e.our_damage}<span style={{ color: colors.textTertiary }}> / {e.their_hp}HP</span>
                    </td>
                    <td style={{ padding: '4px 6px', textAlign: 'right', fontWeight: 700, color: e.kills_in === 1 ? colors.success : e.kills_in === 2 ? colors.primary : colors.textTertiary }}>
                      {e.kills_in === 1 ? t('counter_pick_kills_1') : e.kills_in === 2 ? t('counter_pick_kills_2') : '—'}
                    </td>
                    <td style={{ padding: '4px 6px', color: colors.textSecondary, whiteSpace: 'nowrap' }}>
                      {e.their_skill} {e.their_damage}
                      <SourceBadge source={threatBuilds?.[e.threat]} />
                    </td>
                    <td style={{ padding: '4px 6px', textAlign: 'right', color: e.survives_hits >= 2 ? colors.success : e.survives_hits >= 1 ? colors.warning : colors.error }}>
                      {e.survives_hits >= 9 ? '∞' : t('counter_pick_survives', { n: e.survives_hits })}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
            {/* 口径脚注（B 批）：worst-case 与实战/假设口径一句话说明——静默回退显性化（L1-019） */}
            <div style={{ fontSize: 10, color: colors.textTertiary, lineHeight: 1.6, marginBottom: 10 }}>
              {t('counter_pick_source_note')}
            </div>
          </>
        )}

        {/* 操作行：一键采纳 + 换一个 */}
        <div style={{ display: 'flex', gap: 8 }}>
          <button
            type="button"
            data-testid="counter_pick_adopt"
            disabled={busy}
            onClick={onAdopt}
            style={{
              flex: 1, padding: '8px 0', borderRadius: borderRadius.r10, border: 'none', cursor: 'pointer',
              background: colors.primary, color: colors.onPrimary, fontSize: 14, fontWeight: 600,
            }}
          >
            {t('counter_pick_adopt')}
          </button>
          <button
            type="button"
            onClick={onRotate}
            style={{
              padding: '8px 14px', borderRadius: borderRadius.r10, cursor: 'pointer', fontSize: 13,
              border: `1px solid ${colors.border}`, background: colors.surface, color: colors.textSecondary,
            }}
          >
            {t('counter_pick_rotate')}
          </button>
        </div>
      </div>
    </HarmonyCard>
  );
}
