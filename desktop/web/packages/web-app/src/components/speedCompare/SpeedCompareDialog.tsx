/**
 * SpeedCompareDialog — 速度两两对比弹窗
 *
 * 需求（2026-09-13 用户确认口径）：
 * - 从速度定位浮窗进入，选取两只精灵，各自调整性格（加速/中性/减速）、速度个体（0/7/8/9/10）
 *   与速度加成（固定值 / 百分比），实时给出「谁更快 + 速度差」。
 * - A 侧由定位浮窗带当前配置预填；B 侧为空，需搜索选择。
 *
 * 数值计算全部走 core/speedCompareCore 纯函数（compareSpeedSides / resolveSpeedSide）。
 * 精灵检索走 searchPetForms（家族名 / 精灵名 / 形态名），不受速度线页面筛选条件约束。
 *
 * ✅ 符合 L1-003（UI 仅渲染）、L1-007/008（颜色/间距取自 shared-ui tokens）
 */
import { useEffect, useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { colors, Modal, spacing, tint, borderRadius } from '@loyshowdown/shared-ui';
import { petAvatarUrl, type PetFamily } from '../../data/petCatalog';
import {
  DEFAULT_SPEED_BONUS,
  DEFAULT_SPEED_IV,
  DEFAULT_SPEED_NATURE,
  compareSpeedSides,
  resolveSpeedSide,
  searchPetForms,
  type SpeedNatureLevel,
  type SpeedSideInput,
} from '../../core/speedCompareCore';
import { SpeedBonusInput } from './SpeedBonusInput';
import { SpeedConfigSelector } from './SpeedConfigSelector';

interface Props {
  open: boolean;
  onClose: () => void;
  /** 全量家族（检索用） */
  families: PetFamily[];
  /** A 侧初值（由速度定位浮窗带入；null = 空） */
  initialA: SpeedSideInput | null;
}

/** 形态展示名（精灵名 · 形态名） */
function formLabel(side: SpeedSideInput): string {
  return side.form.formName ? `${side.form.petName} · ${side.form.formName}` : side.form.petName;
}

/** 单侧编辑区：未选 → 搜索选择；已选 → 立绘 + 名称 + 速度 + 档位调整 + 重选 */
function SideEditor({
  label,
  side,
  families,
  onChange,
  testIdPrefix,
}: {
  label: string;
  side: SpeedSideInput | null;
  families: PetFamily[];
  onChange: (side: SpeedSideInput | null) => void;
  testIdPrefix: string;
}) {
  const { t } = useTranslation();
  const [q, setQ] = useState('');
  const results = useMemo(() => searchPetForms(families, q, 8), [families, q]);

  if (side) {
    const speed = resolveSpeedSide(side).speed;
    const avatar = petAvatarUrl(side.family.name, side.form);
    return (
      <div
        data-testid={`speed_compare_side_${testIdPrefix}`}
        style={{
          flex: 1,
          minWidth: 240,
          border: `1px solid ${colors.border}`,
          borderRadius: borderRadius.lg,
          padding: spacing.md,
          display: 'flex',
          flexDirection: 'column',
          gap: spacing.sm,
          background: colors.surfaceSecondary,
        }}
      >
        <div style={{ display: 'flex', alignItems: 'center', gap: spacing.sm }}>
          {avatar ? (
            <img src={avatar} alt={side.form.petName} width={36} height={36} style={{ width: 36, height: 36, borderRadius: borderRadius.md, objectFit: 'cover', flexShrink: 0 }} />
          ) : null}
          <div style={{ minWidth: 0, flex: 1 }}>
            <div style={{ fontSize: 11, color: colors.textTertiary }}>{label}</div>
            <div style={{ fontSize: 13, fontWeight: 600, color: colors.text, whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }} title={formLabel(side)}>
              {formLabel(side)}
            </div>
          </div>
          <span style={{ fontSize: 20, fontWeight: 700, color: colors.primary, flexShrink: 0 }} data-testid={`speed_compare_speed_${testIdPrefix}`}>
            {speed}
          </span>
        </div>
        <SpeedConfigSelector
          natureLevel={side.natureLevel}
          ivUserView={side.ivUserView}
          onNatureChange={(level: SpeedNatureLevel) => onChange({ ...side, natureLevel: level })}
          onIvChange={(iv: number) => onChange({ ...side, ivUserView: iv })}
          testIdPrefix={testIdPrefix}
        />
        <SpeedBonusInput
          bonus={side.bonus}
          onChange={(bonus) => onChange({ ...side, bonus })}
          testIdPrefix={testIdPrefix}
        />
        <button
          type="button"
          data-testid={`speed_compare_reselect_${testIdPrefix}`}
          onClick={() => onChange(null)}
          style={{
            alignSelf: 'flex-start',
            border: `1px solid ${colors.border}`,
            background: 'transparent',
            color: colors.textSecondary,
            borderRadius: borderRadius.r6,
            padding: '3px 10px',
            fontSize: 11,
            cursor: 'pointer',
          }}
        >
          {t('speed_compare_reselect')}
        </button>
      </div>
    );
  }

  return (
    <div
      data-testid={`speed_compare_side_${testIdPrefix}`}
      style={{
        flex: 1,
        minWidth: 240,
        border: `1px solid ${colors.border}`,
        borderRadius: borderRadius.lg,
        padding: spacing.md,
        display: 'flex',
        flexDirection: 'column',
        gap: spacing.xs,
        background: colors.surfaceSecondary,
      }}
    >
      <div style={{ fontSize: 11, color: colors.textTertiary }}>{label}</div>
      <input
        type="search"
        value={q}
        data-testid={`speed_compare_search_${testIdPrefix}`}
        placeholder={t('speed_compare_search_placeholder')}
        onChange={(e) => setQ(e.target.value)}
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
      {q.trim().length === 0 ? (
        <span style={{ fontSize: 11, color: colors.textTertiary }}>{t('speed_compare_pick_hint')}</span>
      ) : results.length === 0 ? (
        <span style={{ fontSize: 11, color: colors.textTertiary }}>{t('speed_compare_no_result')}</span>
      ) : (
        <div style={{ display: 'flex', flexDirection: 'column', maxHeight: 180, overflowY: 'auto' }}>
          {results.map((m) => (
            <button
              key={`${m.family.id}-${m.form.formId}`}
              type="button"
              data-testid={`speed_compare_option_${testIdPrefix}_${m.family.id}_${m.form.formId}`}
              onClick={() =>
                onChange({
                  family: m.family,
                  form: m.form,
                  natureLevel: DEFAULT_SPEED_NATURE,
                  ivUserView: DEFAULT_SPEED_IV,
                  bonus: DEFAULT_SPEED_BONUS,
                })
              }
              style={{
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'space-between',
                gap: spacing.sm,
                padding: '6px 8px',
                borderRadius: borderRadius.r6,
                border: 'none',
                background: 'transparent',
                color: colors.text,
                fontSize: 12,
                textAlign: 'left',
                cursor: 'pointer',
              }}
            >
              <span style={{ whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>
                {m.form.formName ? `${m.form.petName} · ${m.form.formName}` : m.form.petName}
              </span>
              <span style={{ color: colors.textTertiary, flexShrink: 0 }}>{m.form.baseStats.speed}</span>
            </button>
          ))}
        </div>
      )}
    </div>
  );
}

/** 对比结果（双方速度条 + 判定文案） */
function CompareResult({ a, b }: { a: SpeedSideInput; b: SpeedSideInput }) {
  const { t } = useTranslation();
  const result = useMemo(() => compareSpeedSides(a, b), [a, b]);
  const maxSpeed = Math.max(result.a.speed, result.b.speed, 1);
  const rows: Array<{ key: 'a' | 'b'; label: string; speed: number }> = [
    { key: 'a', label: formLabel(result.a), speed: result.a.speed },
    { key: 'b', label: formLabel(result.b), speed: result.b.speed },
  ];
  return (
    <div data-testid="speed_compare_result" style={{ display: 'flex', flexDirection: 'column', gap: spacing.sm }}>
      <div style={{ fontSize: 14, fontWeight: 700, color: colors.text }}>
        {result.faster === 'tie'
          ? t('speed_compare_tie')
          : t('speed_compare_verdict', { name: result.faster === 'a' ? formLabel(result.a) : formLabel(result.b) })}
      </div>
      {rows.map((row) => {
        const isWinner = result.faster === row.key;
        const barColor = result.faster === 'tie' ? colors.textTertiary : isWinner ? colors.success : colors.error;
        return (
          <div key={row.key} style={{ display: 'flex', alignItems: 'center', gap: spacing.sm }}>
            <span style={{ width: 120, flexShrink: 0, fontSize: 12, color: colors.text, whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }} title={row.label}>
              {row.label}
            </span>
            <span style={{ flex: 1, height: 12, borderRadius: borderRadius.r6, background: tint(barColor, 12), overflow: 'hidden' }}>
              <span style={{ display: 'block', height: '100%', width: `${(row.speed / maxSpeed) * 100}%`, borderRadius: borderRadius.r6, background: barColor }} />
            </span>
            <span style={{ width: 40, textAlign: 'right', flexShrink: 0, fontSize: 13, fontWeight: 700, color: barColor }}>{row.speed}</span>
          </div>
        );
      })}
      <div style={{ fontSize: 12, color: colors.textSecondary }}>
        {result.faster === 'tie' ? '' : t('speed_compare_diff_format', { diff: result.diff })}
      </div>
    </div>
  );
}

/** 速度两两对比弹窗 */
export function SpeedCompareDialog({ open, onClose, families, initialA }: Props) {
  const { t } = useTranslation();
  const [sideA, setSideA] = useState<SpeedSideInput | null>(initialA);
  const [sideB, setSideB] = useState<SpeedSideInput | null>(null);

  // 每次打开都以「浮窗带入的 A 侧 + 空 B 侧」重新开始，避免上一轮选择残留
  useEffect(() => {
    if (open) {
      setSideA(initialA);
      setSideB(null);
    }
  }, [open, initialA]);

  return (
    <Modal
      open={open}
      onClose={onClose}
      title={t('speed_compare_title')}
      maxWidth={720}
      footer={
        <button
          type="button"
          onClick={onClose}
          style={{
            padding: '8px 20px',
            borderRadius: borderRadius.md,
            border: 'none',
            background: colors.primary,
            color: '#FFFFFF',
            cursor: 'pointer',
            fontSize: 13,
            fontWeight: 600,
          }}
        >
          {t('speed_compare_close')}
        </button>
      }
    >
      <div style={{ display: 'flex', flexDirection: 'column', gap: spacing.lg }}>
        <div style={{ display: 'flex', gap: spacing.md, flexWrap: 'wrap', alignItems: 'flex-start' }}>
          <SideEditor label={t('speed_compare_side_a')} side={sideA} families={families} onChange={setSideA} testIdPrefix="a" />
          <SideEditor label={t('speed_compare_side_b')} side={sideB} families={families} onChange={setSideB} testIdPrefix="b" />
        </div>
        {sideA && sideB ? (
          <CompareResult a={sideA} b={sideB} />
        ) : (
          <div style={{ fontSize: 12, color: colors.textTertiary }}>{t('speed_compare_pick_both')}</div>
        )}
      </div>
    </Modal>
  );
}
