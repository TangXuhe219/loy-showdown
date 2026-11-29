/**
 * 回放 · AI 赛后复盘区（ADR-143 P2）
 *
 * 单回合分析：即时流式，只存组件内存（切换回合保留本会话结果，刷新即弃——ADR-136）。
 * 整局分析：流式完成后可保存到该局回放（`replayStore.saveReplayAnalysis`），下次打开可见。
 *
 * 数据 = `replayExplain` 版本化提示词（replay-v1）+ 现有 BYOK `askAdvisorWithDoc` 链路。
 * ✅ 符合 F2（提示词版本化）、L1-019（真/影分标不编造）
 */
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { colors, spacing, borderRadius } from '@loyshowdown/shared-ui';
import type { BattleRecord } from '../../data/battleRecordStore';
import type { ReplayFrame, ReplayAnalysis } from '../../data/replayStore';
import { saveReplayAnalysis } from '../../data/replayStore';
import { askAdvisorWithDoc } from '../../core/advisorExplain';
import {
  buildReplayTurnDoc,
  buildReplayWholeGameDoc,
  REPLAY_PROMPT_VERSION,
} from '../../core/replayExplain';
import { selectActiveProfile, useAiAssistantStore } from '../../stores/aiAssistantStore';

export interface BattleReplayAiProps {
  battle: BattleRecord;
  frames: ReplayFrame[];
  currentTurn: number | null;
  /** 已保存的整局分析（回放 meta.analysis.wholeGame）。 */
  savedWhole?: ReplayAnalysis;
  /** 保存成功后回传（上层刷新 replay.analysis，关闭再开仍可见）。 */
  onSaved?: (analysis: ReplayAnalysis) => void;
}

export default function BattleReplayAi({ battle, frames, currentTurn, savedWhole, onSaved }: BattleReplayAiProps) {
  const { t } = useTranslation();
  const [turnTexts, setTurnTexts] = useState<Record<number, string>>({});
  const [wholeText, setWholeText] = useState(savedWhole?.text ?? '');
  const [wholeSaved, setWholeSaved] = useState(Boolean(savedWhole));
  const [aiRunning, setAiRunning] = useState<'turn' | 'whole' | null>(null);
  const [aiNotice, setAiNotice] = useState('');
  const [aiTokens, setAiTokens] = useState<number | null>(null);
  const targetTurn = currentTurn ?? frames[0]?.turn ?? 1;
  const turnAnalysis = turnTexts[targetTurn] ?? '';

  const startAi = async (kind: 'turn' | 'whole'): Promise<void> => {
    if (aiRunning) return;
    setAiNotice('');
    // 无任何逐回合素材（既无回放帧也无记录行动行）→ 明确告知，不发空请求给模型
    //（否则模型只能编造站内数据，必被实体闸撤回，用户看到的就是「没有对局记录」）。
    if (frames.length === 0 && battle.turns.length === 0) {
      setAiNotice(t('replay_ai_no_data'));
      return;
    }
    let state = useAiAssistantStore.getState();
    if (!selectActiveProfile(state)) {
      await state.loadProfiles();
      state = useAiAssistantStore.getState();
    }
    const profile = selectActiveProfile(state);
    if (!profile) {
      setAiNotice(t(state.profilesError ? 'replay_ai_load_failed' : 'replay_ai_no_profile'));
      return;
    }
    const doc = kind === 'turn'
      ? buildReplayTurnDoc(battle, frames, targetTurn)
      : buildReplayWholeGameDoc(battle, frames);
    setAiTokens(doc.approxTokens);
    setAiRunning(kind);
    if (kind === 'turn') setTurnTexts((prev) => ({ ...prev, [targetTurn]: '' }));
    else {
      setWholeText('');
      setWholeSaved(false);
    }
    const result = await askAdvisorWithDoc(doc, profile.id, {
      onDelta: (delta) => {
        if (kind === 'turn') {
          setTurnTexts((prev) => ({ ...prev, [targetTurn]: (prev[targetTurn] ?? '') + delta }));
        } else {
          setWholeText((prev) => prev + delta);
        }
      },
      onDone: () => setAiRunning(null),
      onError: (message) => {
        // 服务端 `error` 事件（内容审核 / 站外实体撤回）语义 = 本次已渲染内容作废：
        // 流式路径已把半成品写进 state，必须清掉，避免用户把被撤回的回答当成有效分析。
        // 整局分析若此前已保存，回退到已保存文本（原始分析仍可查看）。
        if (kind === 'turn') {
          setTurnTexts((prev) => ({ ...prev, [targetTurn]: '' }));
        } else {
          setWholeText(savedWhole?.text ?? '');
          setWholeSaved(Boolean(savedWhole));
        }
        setAiNotice(message);
        setAiRunning(null);
      },
    });
    if (!result) setAiRunning(null);
  };

  const saveWhole = async (): Promise<void> => {
    if (!wholeText.trim()) return;
    const analysis: ReplayAnalysis = {
      text: wholeText,
      promptVersion: REPLAY_PROMPT_VERSION,
      createdAt: Date.now(),
    };
    const ok = await saveReplayAnalysis(battle.id, analysis);
    setWholeSaved(ok);
    setAiNotice(ok ? t('replay_ai_saved') : t('replay_ai_save_failed'));
    if (ok) onSaved?.(analysis);
  };

  return (
    <div style={{ marginTop: spacing.md, borderTop: `1px solid ${colors.border}`, paddingTop: spacing.sm }}>
      <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
        <span style={{ fontSize: 12, fontWeight: 600, color: colors.text }}>{t('replay_ai_title')}</span>
        {aiTokens != null && <span style={{ fontSize: 10, color: colors.textTertiary }}>{t('replay_ai_token_hint', { n: aiTokens })}</span>}
        <span style={{ flex: 1 }} />
        <SegBtn active={aiRunning === 'turn'} onClick={() => void startAi('turn')} label={t('replay_ai_turn')} disabled={aiRunning != null} />
        <SegBtn active={aiRunning === 'whole'} onClick={() => void startAi('whole')} label={t('replay_ai_whole')} disabled={aiRunning != null} />
        {wholeText.trim() && !wholeSaved && (
          <SegBtn active={false} onClick={() => void saveWhole()} label={t('replay_ai_save')} disabled={aiRunning != null} />
        )}
      </div>
      {aiNotice && <div style={{ fontSize: 11, color: colors.warning, marginTop: 4 }}>{aiNotice}</div>}
      {(aiRunning === 'turn' || turnAnalysis) && (
        <div data-testid="replay_ai_turn_text" style={{ marginTop: 6, fontSize: 12, color: colors.text, whiteSpace: 'pre-wrap', lineHeight: 1.7 }}>
          {turnAnalysis || t('replay_ai_running')}
        </div>
      )}
      {(aiRunning === 'whole' || wholeText) && (
        <div data-testid="replay_ai_whole_text" style={{ marginTop: 6, fontSize: 12, color: colors.text, whiteSpace: 'pre-wrap', lineHeight: 1.7 }}>
          {wholeText || t('replay_ai_running')}
          {wholeSaved && <span style={{ marginLeft: 6, fontSize: 10, color: colors.success }}>· {t('replay_ai_saved_badge')}</span>}
        </div>
      )}
    </div>
  );
}

function SegBtn(props: { active: boolean; label: string; onClick: () => void; disabled?: boolean }) {
  return (
    <button
      onClick={props.disabled ? undefined : props.onClick}
      disabled={props.disabled}
      style={{
        padding: '3px 10px',
        borderRadius: borderRadius.round,
        fontSize: 11,
        cursor: props.disabled ? 'not-allowed' : 'pointer',
        border: `1px solid ${props.active ? colors.primary : colors.border}`,
        background: props.active ? colors.primarySoft : 'transparent',
        color: props.disabled ? colors.textTertiary : props.active ? colors.primary : colors.textSecondary,
      }}
    >
      {props.label}
    </button>
  );
}
