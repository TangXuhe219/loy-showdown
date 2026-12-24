/**
 * 对局总结全局 Host（ADR-493 D3）：首局结束后主动询问 + 自动生成触发
 *
 * 流程（2026-12-16 用户口径：询问放**第一局对局结束之后**，不放开局前）：
 * - 监听 `saveBattleRecord` 派发的 `loy:battle-record-saved` 事件（全局唯一入口，覆盖本地 AI /
 *   左右互搏 / 在线对战）；
 * - 设置开关 `autoBattleSummary` 开 → 直接生成并保存（失败 toast 提示，不阻塞对局）；
 * - 开关关且当前账号/设备未就当前版本被问过 → 弹一次非阻断询问：
 *     · 已有模型档案：「开启」= 打开设置开关并生成本局总结；「暂不」= 保持关闭并记已询问；
 *     · 没有模型档案：「去配置」跳转模型档案页（返回后仍可继续选择开启）；「暂不」同上；
 * - 询问本身不触发任何上传（上传属隐私设置独立 opt-in，ADR-493 D6/D7）。
 *
 * ✅ 符合 L1-003（UI 仅渲染）、L1-014（状态在全局 Host）、L1-019（不伪造已保存/推断）
 */
import { useCallback, useEffect, useRef, useState } from 'react';
import { useLocation, useNavigate } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import { colors, spacing, borderRadius, useToast } from '@loyshowdown/shared-ui';
import { BATTLE_RECORD_SAVED_EVENT } from '../../data/battleRecordStore';
import { BATTLE_SUMMARY_UPDATED_EVENT, loadBattleSummary } from '../../data/battleSummaryStore';
import { useBattleSettingsStore } from '../../stores/battleSettingsStore';
import { useAuthStore } from '../../stores/authStore';
import {
  BATTLE_SUMMARY_ASK_DISMISSED_EVENT,
  hasAskedBattleSummary,
  markBattleSummaryAsked,
} from '../../service/battleSummaryAsk';
import {
  BattleSummaryError,
  generateBattleSummaryForRecord,
  resolveBattleSummaryProfile,
} from '../../service/battleSummaryService';
import LlmModelPicker from '../aiAssistant/LlmModelPicker';
import { useFeatureLlm } from '../aiAssistant/useFeatureLlm';
import { formatBeijingDateTime } from '../../utils/beijingTime';

export default function BattleSummaryHost() {
  const { t } = useTranslation();
  const { toast } = useToast();
  const navigate = useNavigate();
  const location = useLocation();
  const [askBattleId, setAskBattleId] = useState<string | null>(null);
  const [askHasProfile, setAskHasProfile] = useState(false);
  // 对局总结首次询问时也可选本功能模型 / 思考档（battle_review 持久偏好）
  const llm = useFeatureLlm('battle_review', { autoLoad: false });
  const pendingRef = useRef<string | null>(null);
  const generatingRef = useRef<Set<string>>(new Set());
  const runAutoGenerateRef = useRef<(battleId: string) => void>(() => {});
  const sessionAskedRef = useRef(false);

  const accountIdOf = (): string | null => useAuthStore.getState().account?.id ?? null;

  const runAutoGenerate = useCallback(
    async (battleId: string): Promise<void> => {
      if (generatingRef.current.has(battleId)) return;
      generatingRef.current.add(battleId);
      try {
        if (await loadBattleSummary(battleId)) return;
        const result = await generateBattleSummaryForRecord(battleId);
        if (!result.saved) throw new Error(t('replay_ai_save_failed'));
        // 2026-12-25：成功通知沿用原 toast 样式，整条可点击跳转对局记录总结区块（北京时间）
        toast(
          t('battle_summary_auto_done_at', { time: formatBeijingDateTime() }),
          'success',
          {
            durationMs: 12000,
            onClick: () => navigate(`/battles/${encodeURIComponent(battleId)}?summary=1`),
          },
        );
        if (typeof window !== 'undefined' && typeof CustomEvent !== 'undefined') {
          try {
            window.dispatchEvent(new CustomEvent(BATTLE_SUMMARY_UPDATED_EVENT, { detail: { battleId } }));
          } catch {
            /* 通知失败不影响已保存总结 */
          }
        }
      } catch (e) {
        let reason = t('battle_summary_auto_no_profile');
        if (e instanceof BattleSummaryError) {
          if (e.code === 'no_profile' || e.code === 'load_failed') {
            reason = t('battle_summary_auto_no_profile');
          } else {
            reason = e.message || t('replay_summary_request_failed');
          }
        } else if (e instanceof Error && e.message) {
          reason = e.message;
        }
        toast(
          `${t('battle_summary_auto_failed', { reason })} · ${t('battle_summary_auto_failed_action')}`,
          'warning',
          {
            durationMs: 12000,
            onClick: () => runAutoGenerateRef.current(battleId),
          },
        );
      } finally {
        generatingRef.current.delete(battleId);
      }
    },
    [t, toast, navigate],
  );
  runAutoGenerateRef.current = (id: string) => void runAutoGenerate(id);

  const openAsk = useCallback(async (battleId: string): Promise<void> => {
    pendingRef.current = battleId;
    let hasProfile = false;
    try {
      const { profile } = await resolveBattleSummaryProfile();
      hasProfile = Boolean(profile);
    } catch {
      hasProfile = false;
    }
    if (pendingRef.current !== battleId) return;
    setAskHasProfile(hasProfile);
    setAskBattleId(battleId);
  }, []);

  // 启动：读取战斗设置（App 启动时不保证 SettingsPage 已 init）
  useEffect(() => {
    useBattleSettingsStore.getState().init();
  }, []);

  // 监听对局落盘事件（第一局结束后询问 / 自动生成）
  useEffect(() => {
    const onSaved = (ev: Event): void => {
      const battleId = (ev as CustomEvent<{ battleId?: string } | undefined>).detail?.battleId;
      if (!battleId) return;
      void (async () => {
        if (await loadBattleSummary(battleId)) return;
        const accountId = accountIdOf();
        const auto = useBattleSettingsStore.getState().autoBattleSummary;
        if (auto) {
          markBattleSummaryAsked(accountId);
          sessionAskedRef.current = true;
          void runAutoGenerate(battleId);
          return;
        }
        if (sessionAskedRef.current || hasAskedBattleSummary(accountId)) return;
        void openAsk(battleId);
      })();
    };
    window.addEventListener(BATTLE_RECORD_SAVED_EVENT, onSaved);
    return () => window.removeEventListener(BATTLE_RECORD_SAVED_EVENT, onSaved);
  }, [openAsk, runAutoGenerate]);

  // 去配置返回后：若待询问局仍在、尚未选择且模型档案已配置好 → 重新弹出询问
  useEffect(() => {
    if (location.pathname === '/ai-assistant/models') return;
    const pending = pendingRef.current;
    if (!pending || askBattleId) return;
    const accountId = accountIdOf();
    if (sessionAskedRef.current || hasAskedBattleSummary(accountId)) {
      pendingRef.current = null;
      return;
    }
    let alive = true;
    void (async () => {
      try {
        if (await loadBattleSummary(pending)) {
          if (alive) pendingRef.current = null;
          return;
        }
        const { profile } = await resolveBattleSummaryProfile();
        if (alive && profile && pendingRef.current === pending) {
          setAskHasProfile(true);
          setAskBattleId(pending);
        }
      } catch {
        /* 档案拉取失败：保持待定，不打扰 */
      }
    })();
    return () => {
      alive = false;
    };
  }, [location.pathname, askBattleId]);

  const handleEnable = (): void => {
    const battleId = askBattleId;
    if (!battleId) return;
    const accountId = accountIdOf();
    markBattleSummaryAsked(accountId);
    sessionAskedRef.current = true;
    useBattleSettingsStore.getState().setAutoBattleSummary(true);
    pendingRef.current = null;
    setAskBattleId(null);
    try {
      window.dispatchEvent(new CustomEvent(BATTLE_SUMMARY_ASK_DISMISSED_EVENT, { detail: { battleId } }));
    } catch {
      /* 事件分发失败不影响主流程 */
    }
    void runAutoGenerate(battleId);
  };

  const handleLater = (): void => {
    const battleId = askBattleId;
    const accountId = accountIdOf();
    markBattleSummaryAsked(accountId);
    sessionAskedRef.current = true;
    pendingRef.current = null;
    setAskBattleId(null);
    try {
      window.dispatchEvent(new CustomEvent(BATTLE_SUMMARY_ASK_DISMISSED_EVENT, { detail: { battleId } }));
    } catch {
      /* 事件分发失败不影响主流程 */
    }
  };

  const handleConfigure = (): void => {
    // 保留 pendingRef：配置完成返回后继续询问；不记已询问（用户尚未做开启/暂不选择）
    setAskBattleId(null);
    navigate('/ai-assistant/models');
  };

  if (!askBattleId) return null;

  return (
    <div
      data-testid="battle_summary_ask"
      role="dialog"
      aria-modal="true"
      style={{
        position: 'fixed',
        inset: 0,
        background: 'rgba(0,0,0,0.5)',
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'center',
        zIndex: 320,
        padding: spacing.lg,
      }}
      onClick={handleLater}
    >
      <div
        onClick={(e) => e.stopPropagation()}
        style={{
          width: '100%',
          maxWidth: 420,
          background: colors.surface,
          borderRadius: borderRadius.xl,
          border: `1px solid ${colors.border}`,
          padding: spacing.lg,
          boxShadow: '0 8px 28px rgba(0,0,0,0.18)',
        }}
      >
        <div style={{ fontSize: 16, fontWeight: 600, color: colors.text, marginBottom: spacing.sm }}>
          {t('battle_summary_ask_title')}
        </div>
        <div style={{ fontSize: 13, color: colors.textSecondary, lineHeight: 1.7 }}>
          {askHasProfile ? t('battle_summary_ask_body') : t('battle_summary_ask_no_profile')}
        </div>
        {askHasProfile ? (
          <div style={{ marginTop: spacing.sm }}>
            <LlmModelPicker
              profiles={llm.profiles}
              profileId={llm.profileId}
              thinkingLevel={llm.thinkingLevel}
              onSelectProfile={llm.setProfile}
              onSelectThinking={llm.setThinkingLevel}
              testId="battle_summary_model_picker"
            />
          </div>
        ) : null}
        <div style={{ display: 'flex', gap: spacing.sm, marginTop: spacing.md, justifyContent: 'flex-end' }}>
          <button
            data-testid="battle_summary_ask_later"
            onClick={handleLater}
            style={{
              padding: '8px 16px',
              borderRadius: borderRadius.round,
              border: `1px solid ${colors.border}`,
              background: colors.surface,
              color: colors.textSecondary,
              fontSize: 13,
              cursor: 'pointer',
            }}
          >
            {t('battle_summary_ask_later')}
          </button>
          {askHasProfile ? (
            <button
              data-testid="battle_summary_ask_enable"
              onClick={handleEnable}
              style={{
                padding: '8px 18px',
                borderRadius: borderRadius.round,
                border: 'none',
                background: colors.primary,
                color: '#FFFFFF',
                fontSize: 13,
                fontWeight: 600,
                cursor: 'pointer',
              }}
            >
              {t('battle_summary_ask_enable')}
            </button>
          ) : (
            <button
              data-testid="battle_summary_ask_configure"
              onClick={handleConfigure}
              style={{
                padding: '8px 18px',
                borderRadius: borderRadius.round,
                border: 'none',
                background: colors.primary,
                color: '#FFFFFF',
                fontSize: 13,
                fontWeight: 600,
                cursor: 'pointer',
              }}
            >
              {t('battle_summary_ask_configure')}
            </button>
          )}
        </div>
      </div>
    </div>
  );
}
