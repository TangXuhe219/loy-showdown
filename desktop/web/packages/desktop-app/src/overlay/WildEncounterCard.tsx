// @theme-fixed: 浮窗固定深色视觉语境（压在游戏画面上，独立于应用主题；ADR-274 §3.3 overlay 组）
/**
 * PVE 野怪卡（ADR-291）：上「当前」、下「上一只」两个区域。
 *
 * 当前实际实现效果：
 * - 标题行是拖动把手（外层传 `onDragStart`，走 Tauri 原生 `startDragging`），不透明窗内直接可用；
 * - 性格显示「名字 + 增益/减益」并按方向配色（增益绿、减益红）；无值显式「未定」；
 * - 属性 3 列 × 2 行（血脉/声音/最大生命、身高/体重/形态），每格上标签下数值；
 * - 空区显示虚线占位；「上一只」整体降透明度以示归档态；
 * - **「上一只」默认折叠**（ADR-291 §十二，2026-11-10 用户口径）：折叠时只留一行
 *   「上一只 + 名字 Lv.x + 展开箭头」，点整行展开；无上一只时整块不渲染（不占版面）。
 */
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { BLOOD_ID_TO_BLOODLINE_NAME, NATURE_ID_TO_MODIFIER, NATURE_ID_TO_NAME } from '@web/core/lineupTables.generated';
import {
  formatGender,
  formatHeight,
  formatNature,
  formatPercent,
  formatVoice,
  formatWeight,
  type WildUnitView,
} from '../lib/wildEncounter';

const C = {
  card: '#1E2A3A',
  cardBorder: '#33445C',
  divider: 'rgba(255,255,255,0.08)',
  text: '#FFFFFF',
  textBody: '#C8D4E4',
  textDim: 'rgba(255,255,255,0.48)',
  brand: '#4FA3F7',
  up: '#5CD08A',
  down: '#F07070',
  warn: '#F0C94A',
  male: '#4FA3F7',
  female: '#E8A0B8',
} as const;

const PLACEHOLDER = '—';

const STAT_LABEL: Record<string, string> = {
  hp: '生命',
  attack: '物攻',
  magicAttack: '魔攻',
  defense: '物防',
  magicDefense: '魔防',
  speed: '速度',
};

/** 性格 id → 增减维（增益/减益方向）；缺表 ⇒ null。 */
function natureModifierChips(natureId: number | null): { label: string; up: boolean }[] | null {
  if (natureId === null) return null;
  const pair = NATURE_ID_TO_MODIFIER[natureId];
  if (!pair) return null;
  return [
    { label: STAT_LABEL[pair[0]] ?? pair[0], up: true },
    { label: STAT_LABEL[pair[1]] ?? pair[1], up: false },
  ];
}

function bloodName(blood: number | null): string | null {
  return blood === null ? null : (BLOOD_ID_TO_BLOODLINE_NAME[blood] ?? String(blood));
}

function withPct(value: string | null, pct: string | null): string | null {
  if (value === null) return pct;
  return pct === null ? value : `${value} · ${pct}`;
}

/** 折叠行里单只野怪的摘要：`名字 Lv.x`；无名字回落 `#confId`（与卡片标题同口径）。 */
function previousSummary(unit: WildUnitView): string {
  const name = unit.name ?? (unit.confId === null ? PLACEHOLDER : `#${unit.confId}`);
  return unit.level === null ? name : `${name} Lv.${unit.level}`;
}

function Chip({ text, color, filled }: { text: string; color: string; filled?: boolean }) {
  return (
    <span
      style={{
        fontSize: 11,
        lineHeight: '16px',
        padding: '0 6px',
        borderRadius: 6,
        border: `1px solid ${color}`,
        background: filled ? `${color}22` : 'transparent',
        color,
        whiteSpace: 'nowrap',
      }}
    >
      {text}
    </span>
  );
}

function Metric({ label, value }: { label: string; value: string }) {
  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 2, minWidth: 0 }}>
      <span style={{ fontSize: 10, color: C.textDim, letterSpacing: 0.5 }}>{label}</span>
      <span style={{ fontSize: 13, color: C.textBody, fontWeight: 600, whiteSpace: 'nowrap' }}>{value}</span>
    </div>
  );
}

function UnitCard({ unit, muted }: { unit: WildUnitView; muted: boolean }) {
  const { t } = useTranslation();
  const nature = formatNature(unit, NATURE_ID_TO_NAME, t('win_overlay_wild_nature_pending'));
  const natureId =
    unit.natureState === 'known' ? unit.natureId : unit.natureState === 'suspect' ? unit.rawNature : null;
  const chips = natureModifierChips(natureId);
  const gender = formatGender(unit.gender);
  const title = unit.name ?? (unit.confId === null ? PLACEHOLDER : `#${unit.confId}`);
  const initial = title.replace(/^#/, '').slice(0, 1);

  return (
    <div
      style={{
        background: C.card,
        border: `1px solid ${C.cardBorder}`,
        borderRadius: 12,
        opacity: muted ? 0.66 : 1,
        display: 'flex',
        flexDirection: 'column',
      }}
    >
      <div
        style={{
          display: 'flex',
          alignItems: 'center',
          gap: 8,
          padding: '10px 12px',
          userSelect: 'none',
          borderBottom: `1px solid ${C.divider}`,
        }}
      >
        <span
          aria-hidden
          style={{
            width: 26,
            height: 26,
            borderRadius: 13,
            background: 'rgba(79,163,247,0.18)',
            border: `1px solid ${C.brand}`,
            color: C.brand,
            fontSize: 13,
            fontWeight: 700,
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
            flexShrink: 0,
          }}
        >
          {initial}
        </span>
        <span style={{ display: 'flex', alignItems: 'baseline', gap: 6, minWidth: 0 }}>
          <span style={{ fontSize: 15, fontWeight: 700, color: C.text, whiteSpace: 'nowrap' }}>{title}</span>
          {gender && (
            <span
              data-testid="overlay_wild_gender"
              style={{ fontSize: 13, fontWeight: 700, color: unit.gender === 1 ? C.male : C.female }}
            >
              {gender}
            </span>
          )}
          {unit.level !== null && <span style={{ fontSize: 12, color: C.textDim }}>Lv.{unit.level}</span>}
        </span>
        <span style={{ flex: '1 1 auto' }} />
        {unit.variant && <Chip text={t('win_overlay_wild_variant')} color={C.warn} filled />}
      </div>

      <div style={{ display: 'flex', alignItems: 'center', gap: 8, padding: '10px 12px' }}>
        <span style={{ fontSize: 10, color: C.textDim, letterSpacing: 0.5, width: 28 }}>
          {t('win_overlay_wild_nature')}
        </span>
        <span
          data-testid="overlay_wild_nature"
          style={{ fontSize: 14, fontWeight: 700, color: nature ? C.text : C.textDim }}
        >
          {nature ?? t('win_overlay_wild_nature_unknown')}
        </span>
        {chips?.map((chip) => (
          <Chip
            key={`${chip.label}-${chip.up}`}
            text={`${chip.label}${chip.up ? '+' : '−'}`}
            color={chip.up ? C.up : C.down}
          />
        ))}
      </div>

      <div
        style={{
          display: 'grid',
          gridTemplateColumns: 'repeat(3, minmax(0, 1fr))',
          rowGap: 8,
          columnGap: 10,
          padding: '0 12px 12px',
        }}
      >
        <Metric label={t('win_overlay_wild_blood')} value={bloodName(unit.blood) ?? PLACEHOLDER} />
        <Metric label={t('win_overlay_wild_voice')} value={formatVoice(unit.voice) ?? PLACEHOLDER} />
        <Metric label={t('win_overlay_wild_max_hp')} value={unit.maxHp === null ? PLACEHOLDER : String(unit.maxHp)} />
        <Metric
          label={t('win_overlay_wild_height')}
          value={withPct(formatHeight(unit.heightCm), formatPercent(unit.heightPercent)) ?? PLACEHOLDER}
        />
        <Metric
          label={t('win_overlay_wild_weight')}
          value={withPct(formatWeight(unit.weightG), formatPercent(unit.weightPercent)) ?? PLACEHOLDER}
        />
        <Metric label={t('win_overlay_wild_form')} value={unit.confId === null ? PLACEHOLDER : `#${unit.confId}`} />
      </div>
    </div>
  );
}

function EmptySlot({ text }: { text: string }) {
  return (
    <div
      style={{
        border: `1px dashed ${C.cardBorder}`,
        borderRadius: 10,
        padding: '14px 12px',
        textAlign: 'center',
        fontSize: 12,
        color: C.textDim,
      }}
    >
      {text}
    </div>
  );
}

export default function WildEncounterCard({
  current,
  previous,
}: {
  current: WildUnitView[];
  previous: WildUnitView[];
}) {
  const { t } = useTranslation();
  /** 上一只是**参照信息**，默认折叠（用户 2026-11-10 口径）；展开态只在本次运行内保持。 */
  const [previousOpen, setPreviousOpen] = useState(false);
  const [previousHover, setPreviousHover] = useState(false);
  const group = (units: WildUnitView[], muted: boolean) => (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
      {units.map((unit, index) => (
        <UnitCard
          key={`${unit.confId ?? 'x'}-${unit.heightCm ?? index}-${unit.weightG ?? index}`}
          unit={unit}
          muted={muted}
        />
      ))}
    </div>
  );
  const previousLabel =
    previous.length === 0
      ? ''
      : previous.length > 1
        ? t('win_overlay_wild_count', { n: previous.length })
        : previousSummary(previous[0]);

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
      <section data-testid="overlay_wild_current_section" style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
        <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
          <span style={{ width: 4, height: 12, background: C.brand, borderRadius: 2 }} />
          <span style={{ fontSize: 11, color: C.textBody, letterSpacing: 1 }}>{t('win_overlay_wild_current')}</span>
        </div>
        {current.length > 0 ? group(current, false) : <EmptySlot text={t('win_overlay_wild_empty')} />}
      </section>
      {previous.length > 0 && (
        <section
          data-testid="overlay_wild_previous_section"
          style={{ display: 'flex', flexDirection: 'column', gap: 6 }}
        >
          {/* 整行是折叠开关：标题 + 摘要 + 箭头，展开后箭头转向下。 */}
          <button
            type="button"
            data-testid="overlay_wild_previous_toggle"
            aria-expanded={previousOpen}
            aria-controls="overlay_wild_previous_body"
            title={t(previousOpen ? 'win_overlay_wild_collapse' : 'win_overlay_wild_expand')}
            onClick={() => setPreviousOpen((open) => !open)}
            onMouseEnter={() => setPreviousHover(true)}
            onMouseLeave={() => setPreviousHover(false)}
            style={{
              display: 'flex',
              alignItems: 'center',
              gap: 6,
              width: '100%',
              padding: '3px 6px',
              margin: 0,
              background: previousHover ? 'rgba(255,255,255,0.06)' : 'transparent',
              border: 'none',
              borderRadius: 6,
              cursor: 'pointer',
              font: 'inherit',
              textAlign: 'left',
              userSelect: 'none',
            }}
          >
            <span aria-hidden style={{ width: 4, height: 12, background: C.textDim, borderRadius: 2 }} />
            <span style={{ fontSize: 11, color: C.textDim, letterSpacing: 1 }}>
              {t('win_overlay_wild_previous')}
            </span>
            {!previousOpen && (
              <span
                data-testid="overlay_wild_previous_summary"
                style={{
                  minWidth: 0,
                  fontSize: 11,
                  color: C.textDim,
                  opacity: 0.8,
                  whiteSpace: 'nowrap',
                  overflow: 'hidden',
                  textOverflow: 'ellipsis',
                }}
              >
                {previousLabel}
              </span>
            )}
            <span style={{ flex: '1 1 auto' }} />
            <span
              aria-hidden
              style={{
                width: 0,
                height: 0,
                borderLeft: '4px solid transparent',
                borderRight: '4px solid transparent',
                borderTop: `5px solid ${C.textDim}`,
                transform: previousOpen ? 'none' : 'rotate(-90deg)',
              }}
            />
          </button>
          {previousOpen && <div id="overlay_wild_previous_body">{group(previous, true)}</div>}
        </section>
      )}
    </div>
  );
}
