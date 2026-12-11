/**
 * 四格标签贡献表单（ADR-463 D3 / S3）。
 *
 * 四个 facet（role / trigger / pairing / counter）各一格：自由文本 + 生效词表自动补全
 * （`GET /social/tags/vocab`，**不在客户端硬编码词条**；词表改动后自动跟随）。
 *
 * 提交 `POST /social/tags/suggest`：命中词表 → matched（幂等记支持）；未命中 → candidate
 * （进候选池待审核，不直接展示）。错误语义按 S2 契约如实呈现、**不自动重试**：
 * - 400 = 文本无效 / 词表 applies_to 不匹配（S2 有意计当日额度，UI 不回滚余额）；
 * - 401 = 登录失效；403 = 无权限；429 = 北京日 20 条额度用完。
 *
 * ✅ 符合 L1-003（UI 仅渲染）/ L1-005（API 走 dexTagsApi）/ L1-007（视觉走 tokens）
 */
import { useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useNavigate } from 'react-router-dom';
import { colors, spacing, borderRadius, shadows } from '@loyshowdown/shared-ui';
import {
  dexTagsApi,
  httpStatusOf,
  type DexTargetType,
  type TagVocabEntryDto,
  type TagSuggestResponse,
} from '../api/dexTags';
import { filterVocabAutocomplete, suggestErrorFeedback, suggestSuccessFeedback } from '../lib/dexTags';
import { useAuthStore } from '../stores/authStore';

/** 四格 facet（顺序固定；effect/timing 属自动标注面，不由用户四格提交）。 */
export const SUGGEST_FACETS = [
  { facet: 'role', labelKey: 'dex_tag_facet_role', hintKey: 'dex_tag_facet_role_hint' },
  { facet: 'trigger', labelKey: 'dex_tag_facet_trigger', hintKey: 'dex_tag_facet_trigger_hint' },
  { facet: 'pairing', labelKey: 'dex_tag_facet_pairing', hintKey: 'dex_tag_facet_pairing_hint' },
  { facet: 'counter', labelKey: 'dex_tag_facet_counter', hintKey: 'dex_tag_facet_counter_hint' },
] as const;

type CellStatus =
  | { kind: 'idle' }
  | { kind: 'sending' }
  | { kind: 'ok'; messageKey: string; params?: Record<string, unknown>; warn?: boolean }
  | { kind: 'error'; messageKey: string };

export function TagSuggestDialog({
  open,
  targetType,
  targetId,
  targetLabelKey,
  onClose,
  onSubmitted,
}: {
  open: boolean;
  targetType: DexTargetType;
  targetId: string;
  /** 目标实体文案键（dex_tag_target_pet / dex_tag_target_skill）。 */
  targetLabelKey: string;
  onClose: () => void;
  /** 命中支持后回调（标签 chips 重新拉取）。 */
  onSubmitted?: () => void;
}) {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const account = useAuthStore((s) => s.account);
  const [vocab, setVocab] = useState<TagVocabEntryDto[]>([]);
  const [vocabVersion, setVocabVersion] = useState<number | null>(null);
  const [vocabLoading, setVocabLoading] = useState(false);
  const [vocabFailed, setVocabFailed] = useState(false);
  const [texts, setTexts] = useState<Record<string, string>>({});
  const [focusedFacet, setFocusedFacet] = useState<string | null>(null);
  const [statuses, setStatuses] = useState<Record<string, CellStatus>>({});
  const panelRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (!open) return;
    let alive = true;
    setVocabLoading(true);
    setVocabFailed(false);
    dexTagsApi
      .getVocab()
      .then((res) => {
        if (!alive) return;
        setVocab(res.tags);
        setVocabVersion(res.vocab_version);
      })
      .catch(() => {
        if (!alive) return;
        setVocab([]);
        setVocabVersion(null);
        setVocabFailed(true);
      })
      .finally(() => {
        if (alive) setVocabLoading(false);
      });
    return () => {
      alive = false;
    };
  }, [open]);

  // Esc 关闭（弹层内不劫持 Tab；回车由各输入框自行处理）
  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [open, onClose]);

  if (!open) return null;

  const submit = async (facet: string) => {
    const raw = (texts[facet] ?? '').trim();
    if (!raw) {
      setStatuses((prev) => ({ ...prev, [facet]: { kind: 'error', messageKey: 'dex_tag_error_empty' } }));
      return;
    }
    setStatuses((prev) => ({ ...prev, [facet]: { kind: 'sending' } }));
    try {
      const res: TagSuggestResponse = await dexTagsApi.suggestTag({
        targetType,
        targetId,
        facet,
        rawText: raw,
      });
      if (res.result === 'matched') {
        setStatuses((prev) => ({
          ...prev,
          [facet]: suggestSuccessFeedback(res),
        }));
        setTexts((prev) => ({ ...prev, [facet]: '' }));
        onSubmitted?.();
      } else {
        setStatuses((prev) => ({
          ...prev,
          [facet]: suggestSuccessFeedback(res),
        }));
        setTexts((prev) => ({ ...prev, [facet]: '' }));
      }
    } catch (err) {
      const status = httpStatusOf(err);
      setStatuses((prev) => ({ ...prev, [facet]: suggestErrorFeedback(status) }));
    }
  };

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label={t('dex_tag_dialog_title', { target: t(targetLabelKey) })}
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
      style={{
        position: 'fixed',
        inset: 0,
        zIndex: 320,
        background: 'rgba(0,0,0,0.35)', // @theme-fixed: 弹层遮罩（中性半透明）
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'center',
        padding: spacing.md,
      }}
    >
      <div
        ref={panelRef}
        style={{
          width: '100%',
          maxWidth: 620,
          maxHeight: 'calc(100vh - 48px)',
          overflowY: 'auto',
          background: colors.surface,
          borderRadius: borderRadius.xl,
          padding: spacing.lg,
          boxShadow: shadows.xl,
        }}
      >
        <div style={{ display: 'flex', alignItems: 'flex-start', gap: spacing.sm }}>
          <div style={{ minWidth: 0, flex: 1 }}>
            <div style={{ fontSize: 15, fontWeight: 700, color: colors.text }}>
              {t('dex_tag_dialog_title', { target: t(targetLabelKey) })}
            </div>
            <div style={{ fontSize: 12, color: colors.textSecondary, marginTop: 4, lineHeight: 1.6 }}>
              {t('dex_tag_dialog_hint')}
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label={t('pet_detail_close')}
            style={{
              border: 'none',
              background: 'transparent',
              color: colors.textSecondary,
              fontSize: 18,
              lineHeight: 1,
              cursor: 'pointer',
              padding: 0,
            }}
          >
            ×
          </button>
        </div>

        {!account ? (
          <div style={{ marginTop: spacing.lg, textAlign: 'center' }}>
            <div style={{ fontSize: 13, color: colors.textSecondary }}>{t('dex_tag_login_required')}</div>
            <button
              type="button"
              onClick={() => navigate('/login')}
              style={{
                marginTop: spacing.md,
                padding: '8px 20px',
                borderRadius: borderRadius.round,
                border: 'none',
                background: colors.primary,
                color: colors.onPrimary,
                fontSize: 13,
                fontWeight: 600,
                cursor: 'pointer',
              }}
            >
              {t('common_go_login')}
            </button>
          </div>
        ) : (
          <>
            {/* 词表状态：版本 / 缺失 / 拉取失败（显式，不假装补全可用） */}
            <div style={{ fontSize: 11, color: colors.textTertiary, marginTop: spacing.sm }}>
              {vocabLoading
                ? t('dex_tag_vocab_loading')
                : vocabFailed
                  ? t('dex_tag_vocab_load_failed')
                  : vocabVersion == null
                    ? t('dex_tag_vocab_missing')
                    : t('dex_tag_vocab_version', { version: vocabVersion })}
            </div>

            <div
              style={{
                display: 'grid',
                gridTemplateColumns: 'repeat(auto-fit, minmax(220px, 1fr))',
                gap: spacing.md,
                marginTop: spacing.md,
              }}
            >
              {SUGGEST_FACETS.map(({ facet, labelKey, hintKey }) => {
                const query = texts[facet] ?? '';
                const matches =
                  focusedFacet === facet
                    ? filterVocabAutocomplete(vocab, { facet, targetType, query, limit: 6 })
                    : [];
                const status = statuses[facet] ?? { kind: 'idle' };
                const listId = `dex-tag-vocab-${facet}`;
                return (
                  <div
                    key={facet}
                    style={{
                      border: `1px solid ${colors.border}`,
                      borderRadius: borderRadius.lg,
                      padding: spacing.md,
                      background: colors.background,
                      display: 'flex',
                      flexDirection: 'column',
                      gap: spacing.sm,
                    }}
                  >
                    <div>
                      <div style={{ fontSize: 13, fontWeight: 700, color: colors.text }}>{t(labelKey)}</div>
                      <div style={{ fontSize: 11, color: colors.textTertiary, marginTop: 2 }}>{t(hintKey)}</div>
                    </div>
                    <div style={{ position: 'relative' }}>
                      <input
                        type="text"
                        value={query}
                        placeholder={t('dex_tag_input_placeholder')}
                        aria-label={t(labelKey)}
                        aria-autocomplete="list"
                        aria-controls={matches.length > 0 ? listId : undefined}
                        onChange={(e) => {
                          const value = e.target.value;
                          setTexts((prev) => ({ ...prev, [facet]: value }));
                          if (status.kind !== 'sending') {
                            setStatuses((prev) => ({ ...prev, [facet]: { kind: 'idle' } }));
                          }
                        }}
                        onFocus={() => setFocusedFacet(facet)}
                        onBlur={() => {
                          // 延迟收起：让建议项的 mousedown 先完成（点击建议不应被 blur 吞掉）
                          window.setTimeout(() => {
                            setFocusedFacet((cur) => (cur === facet ? null : cur));
                          }, 120);
                        }}
                        onKeyDown={(e) => {
                          if (e.key === 'Enter' && !e.nativeEvent.isComposing) {
                            e.preventDefault();
                            void submit(facet);
                          }
                        }}
                        style={{
                          width: '100%',
                          boxSizing: 'border-box',
                          padding: '8px 10px',
                          borderRadius: borderRadius.md,
                          border: `1px solid ${colors.border}`,
                          background: colors.surface,
                          color: colors.text,
                          fontSize: 13,
                          outline: 'none',
                        }}
                      />
                      {matches.length > 0 && (
                        <div
                          id={listId}
                          role="listbox"
                          aria-label={t('dex_tag_vocab_suggestions')}
                          style={{
                            position: 'absolute',
                            top: '100%',
                            left: 0,
                            right: 0,
                            zIndex: 5,
                            marginTop: 2,
                            background: colors.surface,
                            border: `1px solid ${colors.border}`,
                            borderRadius: borderRadius.md,
                            boxShadow: shadows.md,
                            maxHeight: 180,
                            overflowY: 'auto',
                          }}
                        >
                          {matches.map((entry) => (
                            <button
                              key={entry.id}
                              type="button"
                              role="option"
                              aria-selected={false}
                              onMouseDown={(e) => e.preventDefault()}
                              onClick={() => {
                                setTexts((prev) => ({ ...prev, [facet]: entry.name }));
                                setFocusedFacet(null);
                              }}
                              style={{
                                display: 'block',
                                width: '100%',
                                textAlign: 'left',
                                padding: '6px 10px',
                                border: 'none',
                                background: 'transparent',
                                color: colors.text,
                                fontSize: 12,
                                cursor: 'pointer',
                              }}
                            >
                              {entry.name}
                              <span style={{ color: colors.textTertiary, marginLeft: 6 }}>{entry.id}</span>
                            </button>
                          ))}
                        </div>
                      )}
                    </div>
                    <div style={{ display: 'flex', alignItems: 'center', gap: spacing.sm }}>
                      <button
                        type="button"
                        disabled={status.kind === 'sending' || !query.trim()}
                        onClick={() => void submit(facet)}
                        style={{
                          padding: '6px 14px',
                          borderRadius: borderRadius.round,
                          border: 'none',
                          background: colors.primary,
                          color: colors.onPrimary,
                          fontSize: 12,
                          fontWeight: 600,
                          cursor: status.kind === 'sending' || !query.trim() ? 'default' : 'pointer',
                          opacity: status.kind === 'sending' || !query.trim() ? 0.5 : 1,
                        }}
                      >
                        {status.kind === 'sending' ? t('common_sending') : t('dex_tag_submit')}
                      </button>
                      {status.kind === 'ok' && (
                        <span
                          role="status"
                          style={{ fontSize: 11, color: status.warn ? colors.warning : colors.success, lineHeight: 1.4 }}
                        >
                          {t(status.messageKey, status.params)}
                        </span>
                      )}
                      {status.kind === 'error' && (
                        <span role="alert" style={{ fontSize: 11, color: colors.error, lineHeight: 1.4 }}>
                          {t(status.messageKey)}
                        </span>
                      )}
                    </div>
                  </div>
                );
              })}
            </div>
          </>
        )}
      </div>
    </div>
  );
}
