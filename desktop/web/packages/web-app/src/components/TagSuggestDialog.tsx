/**
 * 单输入标签贡献表单（ADR-463 D3 / S3；2026-12-12 用户反馈：四格合并为一个输入 + 一个提示词）。
 *
 * 口径：
 * - 用户只填**一个词或短句**，提示词把四个 facet（定位/时机/搭配/克制）作为写作引导，
 *   不再让用户先做四次分类；
 * - facet 仍是服务端/词表的**元数据**：命中词表时按词条自身的 facet 提交；未命中时
 *   默认 role 进候选池，审核转正时可再归类（候选池本来就要人工过目）；
 * - 自动补全跨全部 facet（`filterVocabAutocomplete` 不传 facet），`applies_to` 仍按
 *   pet/skill 过滤；
 * - 提交 `POST /social/tags/suggest` 的错误语义按 S2 契约如实呈现、**不自动重试**：
 *   400 = 文本无效 / 词表 applies_to 不匹配（S2 有意计当日额度）；401/403/429 同理。
 *
 * ✅ 符合 L1-003（UI 仅渲染）/ L1-005（API 走 dexTagsApi）/ L1-007（视觉走 tokens）
 */
import { useEffect, useState } from 'react';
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
import {
  filterVocabAutocomplete,
  normalizeTagQuery,
  suggestErrorFeedback,
  suggestSuccessFeedback,
} from '../lib/dexTags';
import { useAuthStore } from '../stores/authStore';

type Status =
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
  const [text, setText] = useState('');
  const [focused, setFocused] = useState(false);
  const [status, setStatus] = useState<Status>({ kind: 'idle' });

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

  // Esc 关闭；回车由输入框提交。
  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [open, onClose]);

  if (!open) return null;

  const query = text;
  const matches = focused
    ? filterVocabAutocomplete(vocab, { targetType, query, limit: 8 })
    : [];
  const listId = 'dex-tag-vocab-all';

  const submit = async () => {
    const raw = text.trim();
    if (!raw) {
      setStatus({ kind: 'error', messageKey: 'dex_tag_error_empty' });
      return;
    }
    // facet 是词条元数据：精确命中词条时用词条自己的 facet；但 effect/timing 属自动
    // 标注面，不在用户可提交的四 facet 白名单（S2 会 400）⇒ 回落 role（tag 本身仍按
    // vocab 的 facet 展示/检索；请求里的 facet 只进建议日志）。未命中候选同样默认 role。
    const q = normalizeTagQuery(raw);
    const exact = vocab.find(
      (e) =>
        normalizeTagQuery(e.name) === q ||
        normalizeTagQuery(e.id) === q ||
        (e.aliases ?? []).some((a) => normalizeTagQuery(a) === q),
    );
    const userFacets = new Set(['role', 'trigger', 'pairing', 'counter']);
    const facet = exact && userFacets.has(exact.facet) ? exact.facet : 'role';
    setStatus({ kind: 'sending' });
    try {
      const res: TagSuggestResponse = await dexTagsApi.suggestTag({
        targetType,
        targetId,
        facet,
        rawText: raw,
      });
      setStatus(suggestSuccessFeedback(res));
      setText('');
      if (res.result === 'matched') {
        onSubmitted?.();
      }
    } catch (err) {
      setStatus(suggestErrorFeedback(httpStatusOf(err)));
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
        style={{
          width: '100%',
          maxWidth: 560,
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
                marginTop: spacing.md,
                border: `1px solid ${colors.border}`,
                borderRadius: borderRadius.lg,
                padding: spacing.md,
                background: colors.background,
              }}
            >
              <div style={{ position: 'relative' }}>
                <input
                  type="text"
                  value={query}
                  placeholder={t('dex_tag_input_placeholder')}
                  aria-label={t('dex_tag_single_label')}
                  aria-autocomplete="list"
                  aria-controls={matches.length > 0 ? listId : undefined}
                  onChange={(e) => {
                    setText(e.target.value);
                    if (status.kind !== 'sending') setStatus({ kind: 'idle' });
                  }}
                  onFocus={() => setFocused(true)}
                  onBlur={() => {
                    // 延迟收起：让建议项的 mousedown 先完成
                    window.setTimeout(() => setFocused(false), 120);
                  }}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter' && !e.nativeEvent.isComposing) {
                      e.preventDefault();
                      void submit();
                    }
                  }}
                  style={{
                    width: '100%',
                    boxSizing: 'border-box',
                    padding: '10px 12px',
                    borderRadius: borderRadius.md,
                    border: `1px solid ${colors.border}`,
                    background: colors.surface,
                    color: colors.text,
                    fontSize: 14,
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
                          setText(entry.name);
                          setFocused(false);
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

              <div
                style={{
                  display: 'flex',
                  alignItems: 'center',
                  gap: spacing.sm,
                  marginTop: spacing.sm,
                  flexWrap: 'wrap',
                }}
              >
                <button
                  type="button"
                  disabled={status.kind === 'sending' || !query.trim()}
                  onClick={() => void submit()}
                  style={{
                    padding: '7px 18px',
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
                <span style={{ fontSize: 11, color: colors.textTertiary }}>
                  {t('dex_tag_single_note')}
                </span>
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
          </>
        )}
      </div>
    </div>
  );
}
