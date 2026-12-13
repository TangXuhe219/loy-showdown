/**
 * 技能综合分「分数怎么来的？」问号浮窗 + 公式提案表单（ADR-462 D4 / D6 · S2 / 2026-12-11 改版）
 *
 * 2026-12-11 用户口径：**要完整公式与每个因数的解释，不要内部代号/ADR 编号**。
 * 因此本面板以服务端 `formula_meta.explain` 为唯一内容源（客户端零文案硬编码）：
 * - 主等式：综合分 = 合模分 + 社区校正（当场代入本次数值）；
 * - 「合模分怎么算」「社区校正怎么算」两段：公式（可多行）+ 逐条说明 + 因数解释；
 * - 常数表：中文名 / 数值 / 含义（服务端插值，客户端不重算——L1-018）；
 * - 版本行：合模分产物版本 + 校正公式版本（不再显示 `adr111_*` 之类内部编号）；
 * - 旧服务端/旧产物缺 `explain` 时回落到基础拆层（显式降级，不空白）。
 *
 * 交互沿用 ADR-384 HeatHelpPopover：悬停即看、点击钉住、Esc/点外/滚动关闭、portal + 视口夹取。
 *
 * 2026-12-13 修复：面板经 portal 挂在 body 上，「点外关闭」此前只认问号按钮容器，
 * 点面板内任何元素（含「对规则提意见」按钮）都会先关面板再丢掉点击；现把面板一并视为内部。
 * 悬停关闭加 140ms 余量：从按钮移入面板要穿过缝隙，立即关闭会让悬停模式永远进不了面板。
 * ✅ 符合 L1-003（仅渲染）、L1-007/008（令牌取值）、L1-018（数值/文案服务端下发）
 */
import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { useTranslation } from 'react-i18next';
import { colors, spacing, useToast, typography, borderRadius, HarmonyCard } from '@loyshowdown/shared-ui';
import {
  compositeAnchor,
  submitSkillFormulaProposal,
  type SkillCompositeFields,
  type SkillExplainConstant,
  type SkillExplainSection,
} from '../api/skillFeedback';

/** 聚合口径常数键（仅用于旧服务端回落时按 key 找 i18n 标签；新服务端走 explain）。 */
const AGGREGATION_KEYS = ['gain', 'cap', 'shrink_k', 'default_base', 'reason_weight_full_chars'] as const;

/** 带符号 delta（+1.5 / −0.8 / 0）。 */
function fmtDelta(v: number): string {
  if (v == null || Number.isNaN(v)) return '—';
  const r = Math.round(v * 100) / 100;
  return r > 0 ? `+${r}` : `${r}`;
}

/** 数值展示（整数不带小数）。 */
function fmtNum(v: number): string {
  return Number.isInteger(v) ? String(v) : String(Math.round(v * 100) / 100);
}

/** 说明段渲染（公式 + 逐条 + 因数解释）。 */
function ExplainSectionView({ section }: { section: SkillExplainSection }) {
  return (
    <div data-testid="skill_help_section" style={{ marginTop: spacing.sm }}>
      <div style={{ fontSize: 12, fontWeight: 700, color: colors.text }}>{section.title}</div>
      {section.formula ? (
        <div
          style={{
            marginTop: 4,
            padding: '6px 8px',
            background: colors.background,
            borderRadius: borderRadius.r10,
            fontSize: 11,
            lineHeight: 1.7,
            color: colors.text,
            whiteSpace: 'pre-wrap',
            fontVariantNumeric: 'tabular-nums',
          }}
        >
          {section.formula}
        </div>
      ) : null}
      {section.terms?.length ? (
        <div style={{ marginTop: 6, display: 'grid', gap: 4 }}>
          {section.terms.map((t) => (
            <div key={t.term} style={{ fontSize: 11, lineHeight: 1.6, color: colors.textSecondary }}>
              <span style={{ color: colors.text, fontWeight: 700 }}>{t.term}</span>
              {'：'}
              {t.detail}
            </div>
          ))}
        </div>
      ) : null}
      {section.lines?.length ? (
        <div style={{ marginTop: 6, display: 'grid', gap: 3 }}>
          {section.lines.map((line, i) => (
            <div key={i} style={{ fontSize: 11, lineHeight: 1.7, color: colors.textSecondary }}>
              · {line}
            </div>
          ))}
        </div>
      ) : null}
    </div>
  );
}

/** 常数表（中文名 + 数值 + 含义）。 */
function ConstantTable({ title, rows }: { title: string; rows: SkillExplainConstant[] }) {
  if (!rows?.length) return null;
  return (
    <div style={{ marginTop: spacing.sm }}>
      <div style={{ fontSize: 12, fontWeight: 700, color: colors.text }}>{title}</div>
      <div style={{ marginTop: 4, display: 'grid', gap: 4 }}>
        {rows.map((c) => (
          <div key={c.key} style={{ fontSize: 11, lineHeight: 1.6, color: colors.textSecondary }}>
            <span style={{ color: colors.text, fontWeight: 600 }}>
              {c.label} = {fmtNum(c.value)}
            </span>
            {'　'}
            {c.meaning}
          </div>
        ))}
      </div>
    </div>
  );
}

/** 分数旁的小问号：悬停展开完整规则说明，点击钉住/取消（触屏与键盘可用）。 */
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
  const panelRef = useRef<HTMLDivElement>(null);
  const hoverCloseTimer = useRef<number | null>(null);
  // 定时器触发时读最新钉住态，避免「已点钉住」后仍被余量定时器关掉
  const pinnedRef = useRef(pinned);
  pinnedRef.current = pinned;
  const [pos, setPos] = useState<{ top: number; left: number; width: number; maxHeight: number } | null>(null);

  useLayoutEffect(() => {
    if (!open) return;
    const rect = btnRef.current?.getBoundingClientRect();
    if (!rect) return;
    const width = Math.min(380, window.innerWidth - 24);
    const left = Math.max(12, Math.min(rect.right - width, window.innerWidth - width - 12));
    // 面板高度上限：避免长说明越出屏幕底（内容可滚动）。
    const maxHeight = Math.max(240, window.innerHeight - rect.bottom - 24);
    setPos({ top: rect.bottom + 8, left, width, maxHeight });
  }, [open]);

  /** 悬停关闭余量：从按钮移入面板要穿过缝隙，立即关闭会让悬停模式永远进不了面板。 */
  const clearHoverClose = () => {
    if (hoverCloseTimer.current != null) {
      window.clearTimeout(hoverCloseTimer.current);
      hoverCloseTimer.current = null;
    }
  };
  const scheduleHoverClose = () => {
    clearHoverClose();
    if (pinnedRef.current) return;
    hoverCloseTimer.current = window.setTimeout(() => {
      hoverCloseTimer.current = null;
      if (!pinnedRef.current) setOpen(false);
    }, 140);
  };
  const openHover = () => {
    clearHoverClose();
    setOpen(true);
  };

  useEffect(() => clearHoverClose, []);

  useEffect(() => {
    if (!open) return;
    const close = () => {
      setOpen(false);
      setPinned(false);
    };
    window.addEventListener('scroll', close, { passive: true });
    window.addEventListener('resize', close);
    const onDocDown = (e: MouseEvent) => {
      const target = e.target as Node;
      // 面板经 portal 挂在 body 上，须与问号按钮一起视为「内部」；否则点面板内按钮先被关闭再丢点击
      if (panelRef.current?.contains(target)) return;
      if (rootRef.current && !rootRef.current.contains(target)) close();
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') close();
    };
    document.addEventListener('mousedown', onDocDown);
    document.addEventListener('keydown', onKey);
    return () => {
      window.removeEventListener('scroll', close);
      window.removeEventListener('resize', close);
      document.removeEventListener('mousedown', onDocDown);
      document.removeEventListener('keydown', onKey);
    };
  }, [open]);

  const c = props.composite;
  const meta = c?.formula_meta ?? null;
  const explain = meta?.explain ?? null;
  const anchor = c ? compositeAnchor(c) : null;
  const baseText = c ? (c.defaulted ? t('skill_default_score_badge') : `${fmtNum(c.base_score ?? 0)}`) : props.offlineBase != null ? fmtNum(props.offlineBase) : '—';
  const deltaText = c?.correction ? fmtDelta(c.correction.delta) : '—';
  const compositeText = c ? fmtNum(c.composite_score) : props.offlineBase != null ? fmtNum(props.offlineBase) : '—';

  return (
    <div ref={rootRef} style={{ position: 'relative', display: 'inline-flex' }}
      onMouseEnter={openHover}
      onMouseLeave={scheduleHoverClose}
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
        <div
          ref={panelRef}
          data-testid="skill_score_help_popover"
          onMouseEnter={openHover}
          onMouseLeave={scheduleHoverClose}
          style={{ position: 'fixed', top: pos.top, left: pos.left, width: pos.width, zIndex: 240, textAlign: 'left' }}
        >
          <HarmonyCard style={{ padding: spacing.md, boxShadow: '0 8px 24px rgba(0,0,0,0.12)', maxHeight: pos.maxHeight, overflowY: 'auto' }}>
            <div style={{ ...typography.bodySmall, fontWeight: 700, color: colors.text }}>
              {t('skill_score_help_title')}
            </div>

            {/* 主等式：当场代入本次数值，先给结论再讲构成 */}
            <div
              data-testid="skill_score_help_equation"
              style={{
                marginTop: 6,
                padding: '6px 8px',
                background: 'tint(colors.primary, 10)',
                borderRadius: borderRadius.r10,
                fontSize: 12,
                fontWeight: 700,
                color: colors.text,
                fontVariantNumeric: 'tabular-nums',
              }}
            >
              {t('skill_score_equation', {
                composite: compositeText,
                base: baseText,
                delta: deltaText,
              })}
            </div>

            {/* 拆层三行（数值） */}
            <div style={{ display: 'grid', gap: 4, marginTop: spacing.sm }}>
              <HelpRow label={t('skill_score_help_base')} testId="skill_score_help_base">
                {c?.defaulted ? t('skill_default_score_badge') : baseText}
              </HelpRow>
              <HelpRow label={t('skill_score_help_correction')} testId="skill_score_help_correction">
                {c?.correction
                  ? `${deltaText} · ${t('skill_score_help_samples')} ${c.samples} · ${t('skill_score_help_correction_ver', { ver: c.correction_version ?? '—' })}`
                  : t('skill_score_help_offline_note')}
              </HelpRow>
              <HelpRow label={t('skill_score_help_composite')} testId="skill_score_help_composite">
                {compositeText}
              </HelpRow>
            </div>

            {explain ? (
              <>
                {explain.composite ? <ExplainSectionView section={explain.composite} /> : null}
                {explain.base ? <ExplainSectionView section={explain.base} /> : null}
                {explain.correction ? <ExplainSectionView section={explain.correction} /> : null}
                <ConstantTable title={t('skill_score_help_constants_correction')} rows={explain.constants?.correction ?? []} />
                <ConstantTable title={t('skill_score_help_constants_base')} rows={explain.constants?.base ?? []} />
              </>
            ) : (
              // 旧服务端/旧产物：显式降级，只给基础拆层（不空白、也不编文案）。
              <div style={{ fontSize: 11, color: colors.textTertiary, marginTop: spacing.sm, lineHeight: 1.6 }}>
                {t('skill_score_help_offline_note')}
              </div>
            )}

            {c?.defaulted ? (
              <div style={{ fontSize: 11, color: colors.textTertiary, marginTop: spacing.sm, lineHeight: 1.6 }}>
                {t('skill_score_help_default_note')}
              </div>
            ) : null}

            {/* 版本行：产物版本 + 校正公式版本（不显示内部公式代号） */}
            <div style={{ fontSize: 10, color: colors.textTertiary, marginTop: spacing.sm, lineHeight: 1.6 }}>
              {t('skill_score_help_version_line', {
                score: c?.score_version ?? '—',
                corr: c?.correction_version ?? '—',
              })}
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

/** 提案弹窗文案包。 */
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
  const targets: Array<{ key: string; current: string }> =
    proposalType === 'skill_formula'
      ? Object.entries(meta?.constants ?? {}).map(([key, v]) => ({ key, current: fmtNum(v) }))
      : meta?.aggregation
        ? AGGREGATION_KEYS.filter((k) => aggHasKey(meta.aggregation, k)).map((k) => ({
            key: k,
            current: fmtNum((meta.aggregation as Record<string, number>)[k]),
          }))
        : [];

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

/** aggregation 块键存在性（窄化用）。 */
function aggHasKey(agg: NonNullable<SkillCompositeFields['formula_meta']>['aggregation'], key: string): boolean {
  return agg != null && key in (agg as unknown as Record<string, unknown>);
}
