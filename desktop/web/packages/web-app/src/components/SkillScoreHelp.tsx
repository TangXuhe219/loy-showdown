/**
 * 技能综合分「分数怎么来的？」问号浮窗 + 公式提案表单（ADR-462 D4 / D6 · S2）
 *
 * SkillScoreHelpPopover：分数旁小问号，交互对齐 ADR-384 HeatHelpPopover
 * （悬停即看、点击钉住、Esc/点外/滚动关闭、portal + 视口夹取）。内容 = 综合
 * 分拆层：合模分（公式名 v 版本）→ 社区校正（delta / N / correction 版）→
 * 综合分 → 公式摘要与适用常数（formula_meta + aggregation 全部服务端下发，
 * 客户端零硬编码，L1-018）；缺合模分时显式「默认分」说明（L1-019）。
 * 「对规则提意见」入口 → FormulaProposalDialog（提案锚定版本，走 D6 收件箱）。
 *
 * FormulaProposalDialog：提案类型（合模分公式常数 / 综合分聚合口径）+ 目标常数
 * （下拉 = formula_meta.constants / formula_meta.aggregation 键，服务端下发）
 * + 当前值（自动预填）+ 建议值 + 理由 + 证据（均必填，ADR D6 提交五元组）。
 * 提案不改分：入库即 pending，采纳→升版本→重算走服务端后续链路。
 *
 * ✅ 符合 L1-003（仅渲染）、L1-007/008（令牌取值）、L1-018（常数服务端下发）
 */
import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { useTranslation } from 'react-i18next';
import { colors, spacing, useToast, typography, borderRadius, HarmonyCard } from '@loyshowdown/shared-ui';
import {
  compositeAnchor,
  submitSkillFormulaProposal,
  type SkillCompositeFields,
} from '../api/skillFeedback';

/** 聚合口径常数键（服务端 formula_meta.aggregation 的键集合；文案 i18n 化，数值不落端侧）。 */
const AGGREGATION_KEYS = ['gain', 'cap', 'shrink_k', 'default_base', 'reason_weight_full_chars'] as const;

/** 数值展示：去掉浮点尾零（0.15 → 0.15、8 → 8、20 → 20）。 */
function fmtNum(v: number): string {
  return String(v);
}

/** 带符号 delta（+1.5 / −0.8 / 0）。 */
function fmtDelta(v: number): string {
  if (v == null || Number.isNaN(v)) return '—';
  const r = Math.round(v * 100) / 100;
  return r > 0 ? `+${r}` : `${r}`;
}

/** 通用小行（label + value）。 */
function HelpRow(props: { label: string; children: React.ReactNode; testId?: string }) {
  return (
    <div
      data-testid={props.testId}
      style={{ display: 'flex', justifyContent: 'space-between', gap: spacing.sm, fontSize: 12, lineHeight: 1.7 }}
    >
      <span style={{ color: colors.textSecondary, flexShrink: 0 }}>{props.label}</span>
      <span style={{ color: colors.text, fontWeight: 600, fontVariantNumeric: 'tabular-nums', textAlign: 'right' }}>
        {props.children}
      </span>
    </div>
  );
}

/** 分数旁的小问号：悬停展开综合分拆层，点击钉住/取消（触屏与键盘可用）。 */
export function SkillScoreHelpPopover(props: {
  /** 服务端综合分 8 字段（在线必传；null = 离线回退——只展示本地公式信息）。 */
  composite: SkillCompositeFields | null;
  /** 本地产物合模分（离线回退显示；null = 本地也无）。 */
  offlineBase?: number | null;
}) {
  const { t } = useTranslation();
  const [open, setOpen] = useState(false);
  const [pinned, setPinned] = useState(false);
  const [proposing, setProposing] = useState(false);
  const rootRef = useRef<HTMLDivElement>(null);
  const btnRef = useRef<HTMLButtonElement>(null);
  const [pos, setPos] = useState<{ top: number; left: number; width: number } | null>(null);

  useLayoutEffect(() => {
    if (!open) return;
    const rect = btnRef.current?.getBoundingClientRect();
    if (!rect) return;
    const width = Math.min(340, window.innerWidth - 24);
    const left = Math.max(12, Math.min(rect.right - width, window.innerWidth - width - 12));
    setPos({ top: rect.bottom + 8, left, width });
  }, [open]);

  useEffect(() => {
    if (!open) return;
    const close = () => {
      setOpen(false);
      setPinned(false);
    };
    window.addEventListener('scroll', close, { passive: true });
    window.addEventListener('resize', close);
    const onDocDown = (e: MouseEvent) => {
      if (rootRef.current && !rootRef.current.contains(e.target as Node)) close();
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') close();
    };
    document.addEventListener('mousedown', onDocDown);
    document.addEventListener('keydown', onKey);
    return () => {
      window.removeEventListener('scroll', close);
      window.removeEventListener('resize', close);
      window.removeEventListener('mousedown', onDocDown);
      document.removeEventListener('keydown', onKey);
    };
  }, [open]);

  const c = props.composite;
  const meta = c?.formula_meta ?? null;
  const agg = meta?.aggregation ?? null;
  // 提案锚：必须是在线组合锚（离线只有产物 generated_at_unix，不满足服务端
  // `数字:数字` 校验 → 离线不出提案入口，提示校正需联网）。
  const anchor = c ? compositeAnchor(c) : null;

  return (
    <div ref={rootRef} style={{ position: 'relative', display: 'inline-flex' }}
      onMouseEnter={() => setOpen(true)}
      onMouseLeave={() => { if (!pinned) setOpen(false); }}
    >
      <button
        ref={btnRef}
        type="button"
        data-testid="skill_score_help"
        aria-label={t('skill_score_help_aria')}
        aria-expanded={open}
        onClick={() => {
          const next = !open || !pinned;
          setPinned(next);
          setOpen(next);
        }}
        style={{
          width: 18,
          height: 18,
          borderRadius: borderRadius.round,
          border: `1px solid ${open ? colors.primary : colors.border}`,
          background: open ? colors.primarySoft : colors.surface,
          color: open ? colors.primary : colors.textTertiary,
          fontSize: 11,
          fontWeight: 700,
          lineHeight: 1,
          cursor: 'pointer',
          display: 'inline-flex',
          alignItems: 'center',
          justifyContent: 'center',
          padding: 0,
        }}
      >
        ?
      </button>

      {open && pos && createPortal(
        <div data-testid="skill_score_help_popover" style={{ position: 'fixed', top: pos.top, left: pos.left, width: pos.width, zIndex: 240, textAlign: 'left' }}>
          <HarmonyCard style={{ padding: spacing.md, boxShadow: '0 8px 24px rgba(0,0,0,0.12)' }}>
            <div style={{ ...typography.bodySmall, fontWeight: 700, color: colors.text, marginBottom: spacing.sm }}>
              {t('skill_score_help_title')}
            </div>
            <div style={{ display: 'grid', gap: 4 }}>
              <HelpRow label={t('skill_score_help_base')} testId="skill_score_help_base">
                {c
                  ? c.defaulted
                    ? t('skill_default_score_badge')
                    : `${fmtNum(c.base_score ?? 0)} 分`
                  : props.offlineBase != null
                    ? `${fmtNum(props.offlineBase)} 分`
                    : '—'}
              </HelpRow>
              <HelpRow label={t('skill_score_help_formula')}>
                {meta?.name
                  ? `${meta.name}${meta.version != null ? ` v${meta.version}` : ''}`
                  : '—'}
              </HelpRow>
              <HelpRow label={t('skill_score_help_correction')} testId="skill_score_help_correction">
                {c?.correction
                  ? `${fmtDelta(c.correction.delta)} · ${t('skill_score_help_samples')} ${c.samples} · correction v${c.correction_version ?? '—'}`
                  : t('skill_score_help_offline_note')}
              </HelpRow>
              <HelpRow label={t('skill_score_help_composite')} testId="skill_score_help_composite">
                {c ? fmtNum(c.composite_score) : props.offlineBase != null ? fmtNum(props.offlineBase) : '—'}
              </HelpRow>
              {agg ? (
                <div data-testid="skill_score_help_constants" style={{ fontSize: 11, color: colors.textTertiary, lineHeight: 1.7 }}>
                  {t('skill_score_help_correction_constants')}：
                  {AGGREGATION_KEYS.map((k, i) => (
                    <span key={k}>
                      {i > 0 ? ' · ' : ''}
                      {t(`skill_formula_agg_${k}`)} {fmtNum(agg[k])}
                    </span>
                  ))}
                </div>
              ) : null}
              {meta?.summary ? (
                <div style={{ fontSize: 11, color: colors.textTertiary, lineHeight: 1.6 }}>{meta.summary}</div>
              ) : null}
              {c?.defaulted ? (
                <div style={{ fontSize: 11, color: colors.textTertiary, lineHeight: 1.6 }}>
                  {t('skill_score_help_default_note')}
                </div>
              ) : null}
              {c && !c.defaulted && props.offlineBase != null && c.score_version == null ? (
                <div style={{ fontSize: 11, color: colors.textTertiary, lineHeight: 1.6 }}>
                  {t('skill_score_help_offline_note')}
                </div>
              ) : null}
            </div>
            {anchor ? (
              <button
                data-testid="skill_score_propose"
                onClick={() => setProposing(true)}
                style={{
                  marginTop: spacing.sm,
                  width: '100%',
                  border: `1px solid ${colors.primary}`,
                  background: colors.surface,
                  color: colors.primary,
                  borderRadius: borderRadius.r10,
                  padding: '6px 10px',
                  fontSize: 12,
                  fontWeight: 700,
                  cursor: 'pointer',
                }}
              >
                {t('skill_score_help_propose')}
              </button>
            ) : null}
          </HarmonyCard>
        </div>,
        document.body,
      )}

      {proposing && c ? (
        <FormulaProposalDialog composite={c} onClose={() => setProposing(false)} />
      ) : null}
    </div>
  );
}

/**
 * 公式提案表单（ADR-462 D6 S1b：POST /data-proposals/formula；共用收件箱按
 * proposal_type 分）。目标常数下拉 = 服务端下发常数键；当前值自动预填只读。
 */
export function FormulaProposalDialog(props: { composite: SkillCompositeFields; onClose: () => void }) {
  const { t } = useTranslation();
  const { toast } = useToast();
  const [proposalType, setProposalType] = useState<'skill_formula' | 'aggregation_formula'>('skill_formula');
  const [target, setTarget] = useState('');
  const [proposedValue, setProposedValue] = useState('');
  const [reason, setReason] = useState('');
  const [evidence, setEvidence] = useState('');
  const [submitting, setSubmitting] = useState(false);

  const meta = props.composite.formula_meta;
  // 目标集合全部来自服务端下发（formula_meta.constants / aggregation），禁端侧造键（L1-018）。
  const targets: Array<{ key: string; current: string }> =
    proposalType === 'skill_formula'
      ? Object.entries(meta?.constants ?? {}).map(([key, v]) => ({ key, current: fmtNum(v) }))
      : meta?.aggregation
        ? AGGREGATION_KEYS.filter((k) => aggHasKey(meta.aggregation, k)).map((k) => ({
            key: k,
            current: fmtNum((meta.aggregation as Record<string, number>)[k]),
          }))
        : [];

  // 类型切换 / 首次进入：目标回落到第一项（无目标集合 = 服务端未下发，禁提交）。
  useEffect(() => {
    setTarget('');
  }, [proposalType]);
  useEffect(() => {
    if (!target && targets.length > 0) setTarget(targets[0].key);
  }, [target, targets]);

  const current = targets.find((x) => x.key === target)?.current ?? '';
  const canSubmit =
    targets.length > 0 && target !== '' && proposedValue.trim() !== '' && reason.trim() !== '' && evidence.trim() !== '' && !submitting;

  const submit = async () => {
    if (!canSubmit) return;
    const anchor = compositeAnchor(props.composite);
    if (!anchor) {
      toast(t('skill_formula_proposal_failed'), 'error');
      return;
    }
    setSubmitting(true);
    try {
      await submitSkillFormulaProposal({
        proposal_type: proposalType,
        anchor,
        target,
        current_value: current,
        proposed_value: proposedValue.trim(),
        reason: reason.trim(),
        evidence: evidence.trim(),
      });
      toast(t('skill_formula_proposal_success'), 'success');
      props.onClose();
    } catch {
      toast(t('skill_formula_proposal_failed'), 'error');
    } finally {
      setSubmitting(false);
    }
  };

  const fieldStyle = {
    width: '100%',
    border: `1px solid ${colors.border}`,
    borderRadius: borderRadius.r10,
    padding: '8px 10px',
    fontSize: 13,
    color: colors.text,
    background: colors.background,
    fontFamily: 'inherit',
  } as const;

  return (
    <div
      data-testid="skill_formula_proposal_dialog"
      onClick={props.onClose}
      style={{
        position: 'fixed',
        inset: 0,
        background: 'rgba(0,0,0,0.4)', /* @theme-fixed: 遮罩/压暗底（固定不透明度） */
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'center',
        zIndex: 260,
        padding: spacing.lg,
      }}
    >
      <div
        onClick={(e) => e.stopPropagation()}
        style={{
          width: '100%',
          maxWidth: 400,
          background: colors.surface,
          borderRadius: borderRadius.card,
          padding: spacing.lg,
          maxHeight: '86vh',
          overflowY: 'auto',
        }}
      >
        <div style={{ fontSize: 16, fontWeight: 700, color: colors.text }}>
          {t('skill_formula_proposal_title')}
        </div>
        <div style={{ fontSize: 12, color: colors.textSecondary, marginTop: 4, lineHeight: 1.6 }}>
          {t('skill_formula_proposal_sub')}
        </div>

        <div style={{ display: 'grid', gap: 8, marginTop: spacing.md }}>
          <label style={{ fontSize: 12, color: colors.textSecondary }}>
            {t('skill_formula_proposal_type')}
            <select
              data-testid="skill_formula_proposal_type"
              value={proposalType}
              onChange={(e) => setProposalType(e.target.value as 'skill_formula' | 'aggregation_formula')}
              style={{ ...fieldStyle, marginTop: 4 }}
            >
              <option value="skill_formula">{t('skill_formula_proposal_type_skill')}</option>
              <option value="aggregation_formula">{t('skill_formula_proposal_type_aggregation')}</option>
            </select>
          </label>
          <label style={{ fontSize: 12, color: colors.textSecondary }}>
            {t('skill_formula_proposal_target')}
            <select
              data-testid="skill_formula_proposal_target"
              value={target}
              onChange={(e) => setTarget(e.target.value)}
              style={{ ...fieldStyle, marginTop: 4 }}
              disabled={targets.length === 0}
            >
              {targets.length === 0 ? <option value="">—</option> : null}
              {targets.map((x) => (
                <option key={x.key} value={x.key}>
                  {proposalType === 'aggregation_formula' ? t(`skill_formula_agg_${x.key}`) : x.key}
                  {' = '}
                  {x.current}
                </option>
              ))}
            </select>
          </label>
          <div style={{ fontSize: 12, color: colors.textSecondary }}>
            {t('skill_formula_proposal_current')}
            <div data-testid="skill_formula_proposal_current" style={{ ...fieldStyle, marginTop: 4, color: colors.textTertiary }}>
              {current || '—'}
            </div>
          </div>
          <input
            data-testid="skill_formula_proposal_value"
            value={proposedValue}
            onChange={(e) => setProposedValue(e.target.value.slice(0, 200))}
            placeholder={t('skill_formula_proposal_proposed')}
            style={fieldStyle}
          />
          <textarea
            data-testid="skill_formula_proposal_reason"
            value={reason}
            onChange={(e) => setReason(e.target.value.slice(0, 500))}
            placeholder={t('skill_formula_proposal_reason')}
            rows={2}
            style={{ ...fieldStyle, resize: 'none' }}
          />
          <textarea
            data-testid="skill_formula_proposal_evidence"
            value={evidence}
            onChange={(e) => setEvidence(e.target.value.slice(0, 200))}
            placeholder={t('skill_formula_proposal_evidence')}
            rows={2}
            style={{ ...fieldStyle, resize: 'none' }}
          />
        </div>

        <div style={{ display: 'flex', alignItems: 'center', gap: 14, marginTop: spacing.md }}>
          <button
            onClick={props.onClose}
            style={{
              border: 'none',
              background: 'transparent',
              color: colors.textSecondary,
              fontSize: 13,
              cursor: 'pointer',
              padding: '8px 4px',
            }}
          >
            {t('trait_quiz_skip')}
          </button>
          <button
            data-testid="skill_formula_proposal_submit"
            onClick={() => void submit()}
            disabled={!canSubmit}
            style={{
              flex: 1,
              background: canSubmit ? colors.primary : 'rgba(0,0,0,0.10)', /* @theme-fixed: 禁用态压暗（固定不透明度） */
              color: canSubmit ? '#FFFFFF' : colors.textSecondary,
              border: 'none',
              borderRadius: borderRadius.lg,
              padding: 12,
              fontSize: 15,
              fontWeight: 700,
              cursor: canSubmit ? 'pointer' : 'default',
            }}
          >
            {t('skill_formula_proposal_submit')}
          </button>
        </div>
      </div>
    </div>
  );
}

/** aggregation 块键存在性（窄化用；键集合由服务端下发，这里只做读取防御）。 */
function aggHasKey(agg: NonNullable<SkillCompositeFields['formula_meta']>['aggregation'], key: string): boolean {
  return agg != null && key in (agg as unknown as Record<string, unknown>);
}
