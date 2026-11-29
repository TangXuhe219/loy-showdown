/**
 * SpeedLineChart — 战斗助手速度线（SVG 纵向中线 · 2026-10-05 用户口径第八版定稿）
 *
 * 用户口径（逐句收敛）：「我方敌方都按照固定的间距排列（12 只精灵纵向等间距排列，
 * 谁快谁在上穿插）；中线不要标实际的速度了（纯参照线，无刻度数字）；敌方点位定位
 * 按最高速；点击呈现的速度区间取最高和最低拉一段——最低点不与任何横线端点重合时
 * 画一半长，重合则延伸到该端点（大致区间，不按精确值处理标尺长度）；水平横线缩短
 * 到与精灵名 4 个字差不多长。」
 *
 * 形态：
 * - 12 只（我方+敌方**混排**）纵向等间距一行一只，行序 = 速度降序（我方按确定速度、
 *   敌方按区间上端）；
 * - 中央纯竖线（无刻度无数字）；每行一条**短横线**（≈4 字长）从组连到中线：我方组在
 *   左（名称右端贴线）、敌方组在右（名称左端贴线）；横线与中线交点 = 该行位置；
 * - 敌方挂点行序即「按最高速」定位；**点击敌方行** → 中线旁显示范围纵向粗段：上端 =
 *   该行位置（最高速），下端 = min 的近似呈现——与任一行代表速度精确重合 → 延伸到
 *   那行的交点高度；不重合 → 画到真实映射中点（半长）；再点取消，点其它切换；
 * - 纯形态无额外元素（数值/刻度一律不上图；信息走悬停 title 与点击范围段文本）。
 *
 * 配色：全图走 shared-ui colors.*（CSS var，随 data-theme 浅/暗双态切换），禁直写 hex。
 *
 * ✅ 符合 L1-003（纯渲染，交互仅选中态）、L1-010（数据驱动）
 */
import { useLayoutEffect, useMemo, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { colors } from '@loyshowdown/shared-ui';
import type { SpeedLineData } from '../core/speedLineCore';

/** 等距行与横线（≈4 个字长：13px × 4 = 52） */
const ROW_H = 42;
const LINE_LEN = 52;
const TOP = 34;
const BOTTOM = 24;

interface Props {
  data: SpeedLineData;
  testId?: string;
  /** 已交手对（enemyFormId → 我方精灵名集合；2026-10-05 用户口径：测过划掉）。
   *  缺省 = 无已测信息（括号全量未划线，局头分析场景）。 */
  testedByEnemy?: Map<number, Set<string>>;
  /** 敌方大众配置速度（formUid → 常配性格下的确定速度；common-builds 链，失败缺省
   *  不显示——增强能力）。范围段旁作直观锚点。 */
  commonSpeedByForm?: Map<number, number>;
}

/** 行宽估算（中文名 8 字上限 → 组宽 ≈ 104 + 头像 28 + 间距 18 ≈ 150，安全余量取 190） */
const GROUP_W = 190;

/** 名称宽度估算（中文≈字号、ASCII≈0.62×字号） */
function estNameWidth(text: string, fontSize = 13): number {
  let w = 0;
  for (const ch of text) w += ch.charCodeAt(0) > 0xff ? fontSize : fontSize * 0.62;
  return w;
}

/** 速度纵向中线（12 只混排等距 + 短横线 + 点击敌方显示范围） */
export function SpeedLineChart({ data, testId = 'speed_chart', testedByEnemy, commonSpeedByForm }: Props) {
  const { t } = useTranslation();
  const { myPoints, enemyRanges, scaleMin, scaleSpan } = data;

  // 2026-10-05 布局适配：容器测量 → viewBox 高随纵横比（SVG 填满侧列高度，
  // 行距自动拉伸——不再横向构图留白「浪费空间」；ResizeObserver 跟随列宽变化）。
  const boxRef = useRef<HTMLDivElement | null>(null);
  const [vbH, setVbH] = useState(620);
  useLayoutEffect(() => {
    const el = boxRef.current;
    if (!el) return;
    const update = () => {
      const { width, height } = el.getBoundingClientRect();
      if (width > 80 && height > 200) setVbH(Math.round((1000 * height) / width));
    };
    update();
    const ro = new ResizeObserver(update);
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  /** 12 只混排（谁快谁在上） */
  const rows = useMemo(() => {
    const all = [
      ...myPoints.map((p) => ({
        kind: 'my' as const,
        formUid: p.formUid,
        petName: p.petName,
        formName: p.formName,
        avatarUrl: p.avatarUrl,
        sortKey: p.speed,
        /** 范围段端点（我方无） */
        topV: null as number | null,
        lowV: null as number | null,
        observed: false,
        displayText: '',
        bonusScenarios: p.bonusScenarios,
      })),
      ...enemyRanges.map((r) => ({
        kind: 'enemy' as const,
        formUid: r.formUid,
        petName: r.petName,
        formName: r.formName,
        avatarUrl: r.avatarUrl,
        sortKey: r.observedMax ?? r.max,
        topV: r.observedMax ?? r.max,
        lowV: r.observedMin ?? r.min,
        observed: r.observed,
        displayText: r.displayText,
        bonusScenarios: [],
      })),
    ];
    return all.sort((a, b) => b.sortKey - a.sortKey);
  }, [myPoints, enemyRanges]);

  // 窄坐标系（560 宽）：显示宽 ≈534px → 缩放 ~0.95，字号/头像几乎原大
  // （此前 1000 宽系在 534px 列里全部缩半 = 「字头像都那么小」根因）。
  const RULER_X = 280;
  /** 动态 viewBox 高（随容器纵横比）：行距与范围段映射全部基于它 → 填满侧列高度 */
  const height = vbH;
  /** 行 i 的纵向位置（等距，均分全高） */
  const rowY = (i: number) => TOP + ((i + 0.5) * (height - TOP - BOTTOM)) / rows.length;
  /** 真实速度 → 纵向 y（仅用于范围段的近似映射；标尺本身不显示刻度） */
  const yOf = (v: number) => {
    const ratio = scaleSpan > 0 ? (v - scaleMin) / scaleSpan : 0.5;
    return TOP + (1 - Math.max(0, Math.min(1, ratio))) * (height - TOP - BOTTOM);
  };

  /** 选中的敌方（点击显示其范围；再点取消） */
  const [selectedIdx, setSelectedIdx] = useState<number | null>(null);

  /** 名称（截断 8 字） */
  const nameOf = (petName: string, formName: string) => {
    const n = formName ? `${petName}·${formName}` : petName;
    return n.length > 8 ? `${n.slice(0, 8)}…` : n;
  };

  return (
    <div data-testid={testId} ref={boxRef} style={{ position: 'relative', height: '100%', minHeight: 300 }}>
      {/* 图例 */}
      <div style={{ display: 'flex', flexWrap: 'wrap', gap: 14, fontSize: 11, color: colors.textTertiary, marginBottom: 8 }}>
        <span style={{ display: 'flex', alignItems: 'center', gap: 5 }}>
          <span style={{ width: 10, height: 10, borderRadius: '50%', background: colors.primary }} />
          {t('battle_assistant_speed_legend_me')}
        </span>
        <span style={{ display: 'flex', alignItems: 'center', gap: 5 }}>
          <span style={{ width: 10, height: 10, borderRadius: '50%', background: colors.error, opacity: 0.7 }} />
          {t('battle_assistant_speed_legend_enemy')}
        </span>
        <span>{t('speed_line_click_hint')}</span>
      </div>

      <svg
        viewBox={`0 0 560 ${height}`}
        style={{ position: 'absolute', inset: 0, width: '100%', height: '100%', display: 'block' }}
        role="img"
        aria-label={t('speed_line_chart_aria')}
      >
        {/* 中央竖线（纯参照，无刻度无数字） */}
        <line x1={RULER_X} y1={TOP - 10} x2={RULER_X} y2={height - BOTTOM + 10} stroke={colors.borderStrong} strokeWidth={2} />

        {/* 选中敌方的速度范围段（贴中线：上端=该行位置；下端按行挂点区段定位——
            2026-10-05 用户口径：低值落在相邻两行挂点速度之间的区段 → 画到区段中点；
            与某行速度精确重合 → 画到那行的链接点位置） */}
        {rows.map((r, i) => {
          if (r.kind !== 'enemy' || i !== selectedIdx) return null;
          const yTop = rowY(i);
          const lowV = r.lowV ?? 0;
          const values = rows.map((o) => o.sortKey);
          // 精确重合：min 与某行代表速度相等 → 该行链接点
          const matchIdx = values.indexOf(lowV);
          let yLow: number;
          if (matchIdx >= 0) {
            yLow = rowY(matchIdx);
          } else {
            // 区段中点：lowV 介于 values[i-1]（大）与 values[i]（小）之间 → 两行挂点的中点
            const nextIdx = values.findIndex((v) => v < lowV);
            yLow = nextIdx <= 0
              ? (rowY(rows.length - 1) + (height - BOTTOM)) / 2
              : (rowY(nextIdx - 1) + rowY(nextIdx)) / 2;
          }
          return (
            <g key={`range-${r.formUid}`}>
              <line x1={RULER_X + 6} y1={yTop} x2={RULER_X + 6} y2={yLow} stroke={colors.error} strokeWidth={8} strokeLinecap="round" data-testid="speed_enemy_range_bar" />
              <line x1={RULER_X} y1={yTop} x2={RULER_X + 12} y2={yTop} stroke={colors.error} strokeWidth={3} />
              <line x1={RULER_X} y1={yLow} x2={RULER_X + 12} y2={yLow} stroke={colors.error} strokeWidth={3} />
              <text x={RULER_X + 18} y={(yTop + yLow) / 2 + 4} fontSize={12} fontWeight={700} fill={colors.error}>
                {r.displayText}
              </text>
              {r.observed && (
                <text x={RULER_X + 18} y={(yTop + yLow) / 2 + 20} fontSize={10} fill={colors.error}>
                  {t('speed_line_narrowed_badge')}
                </text>
              )}
              {/* 大众配置速度锚点（common-builds 链；失败缺省不显示） */}
              {commonSpeedByForm?.get(r.formUid) != null && (
                <text x={RULER_X + 18} y={(yTop + yLow) / 2 + (r.observed ? 36 : 20)} fontSize={11} fill={colors.textSecondary}>
                  {t('speed_line_common_speed', { speed: commonSpeedByForm.get(r.formUid)! })}
                </text>
              )}
            </g>
          );
        })}

        {/* 12 只等距行：短横线连中线 + 组（头像+名称）挂横线外端 */}
        {rows.map((r, i) => {
          const y = rowY(i);
          const name = nameOf(r.petName, r.formName);
          const selected = r.kind === 'enemy' && i === selectedIdx;
          const accent = r.kind === 'my' ? colors.primary : colors.error;
          if (r.kind === 'my') {
            // 我方组在左：名称右端贴横线外端（textAnchor=end），头像随名称宽浮动在名称左
            const nameRight = RULER_X - 108;
            const nameW = estNameWidth(name);
            const avatarCx = nameRight - nameW - 10 - AVATAR_OFFSET;
            return (
              <g key={`my-${r.formUid}-${i}`}>
                {/* 特性加成档位（空心圈挂中线侧） */}
                {r.bonusScenarios.map((s, si) => (
                  <circle key={`b-${i}-${si}`} cx={RULER_X - 10} cy={yOf(s.speed)} r={4} fill={colors.surface} stroke={colors.primary} strokeWidth={2}>
                    <title>{`${r.petName} ${s.description} → ${s.speed}`}</title>
                  </circle>
                ))}
                {/* 短横线（组右缘 → 中线） */}
                <line x1={nameRight + 4} y1={y} x2={RULER_X} y2={y} stroke={accent} strokeWidth={2} data-testid="speed_my_bar">
                  <title>{`${r.petName} ${r.sortKey}`}</title>
                </line>
                {/* 实际速度值（蓝色横线下方，2026-10-05 用户口径） */}
                <text x={RULER_X - 54} y={y + 16} fontSize={11} fontWeight={700} fill={colors.primary} textAnchor="middle">
                  {r.sortKey}
                </text>
                {r.avatarUrl ? (
                  <g>
                    <clipPath id={`clip-${i}`}>
                      <circle cx={avatarCx} cy={y} r={14} />
                    </clipPath>
                    <image href={r.avatarUrl} x={avatarCx - 14} y={y - 14} width={28} height={28} clipPath={`url(#clip-${i})`} preserveAspectRatio="xMidYMid slice" />
                    <circle cx={avatarCx} cy={y} r={14} fill="none" stroke={colors.border} strokeWidth={1.5} />
                  </g>
                ) : null}
                <text x={nameRight} y={y + 5} fontSize={13} fontWeight={600} fill={colors.text} textAnchor="end">
                  {name}
                </text>
              </g>
            );
          }
          // 敌方组在右：名称左端贴横线外端（textAnchor=start），头像随名称宽浮动在名称右
          const nameLeft = RULER_X + 60;
          const nameW = estNameWidth(name);
          const avatarCx = nameLeft + nameW + 10 + AVATAR_OFFSET;
          return (
            <g
              key={`en-${r.formUid}-${i}`}
              style={{ cursor: 'pointer' }}
              onClick={() => setSelectedIdx((prev) => (prev === i ? null : i))}
            >
              {/* 点击热区（透明，覆盖整行右侧） */}
              <rect x={RULER_X} y={y - ROW_H / 2} width={GROUP_W + LINE_LEN} height={ROW_H} fill="transparent" />
              {/* 短横线（中线 → 组左缘；选中加粗） */}
              <line x1={RULER_X} y1={y} x2={nameLeft - 4} y2={y} stroke={accent} strokeWidth={selected ? 3 : 2} data-testid="speed_enemy_bar">
                <title>{`${r.petName} ${r.displayText}`}</title>
              </line>
              {r.avatarUrl ? (
                <g>
                  <clipPath id={`clip-${i}`}>
                    <circle cx={avatarCx} cy={y} r={14} />
                  </clipPath>
                  <image href={r.avatarUrl} x={avatarCx - 14} y={y - 14} width={28} height={28} clipPath={`url(#clip-${i})`} preserveAspectRatio="xMidYMid slice" />
                  <circle cx={avatarCx} cy={y} r={14} fill="none" stroke={selected ? colors.error : colors.border} strokeWidth={selected ? 2 : 1.5} />
                </g>
              ) : null}
              <text x={nameLeft} y={y + 5} fontSize={13} fontWeight={600} fill={colors.text}>
                {name}
              </text>
              {/* 推断价值括号（2026-10-05 用户口径 v2）：只列**未测且速度在当前区间内**
                  的我方精灵（按速度降序 = 优先测高速，速度压制稳定）；已交手的直接隐藏
                  （区间收窄后跌出区间的同样自动移除），剩余候选重新排列；全空不渲染 */}
              {(() => {
                const lo = r.lowV ?? r.topV ?? 0;
                const hi = r.topV ?? 0;
                if (hi <= 0) return null;
                const testedSet = testedByEnemy?.get(r.formUid);
                const advisors = myPoints
                  .filter((m) => m.speed >= lo && m.speed <= hi && !testedSet?.has(m.petName))
                  .sort((a, b) => b.speed - a.speed);
                if (advisors.length === 0) return null;
                // 防溢出：超出画布右缘的候选截断为省略号
                const ADV_STEP = 20;
                const ADV_R = 8;
                const bracketX = nameLeft + nameW + 31; // 本体头像右缘 + 6
                const maxShow = Math.max(0, Math.floor((548 - bracketX - 16) / ADV_STEP));
                const shown = advisors.slice(0, maxShow);
                const hidden = advisors.length - shown.length;
                if (shown.length === 0) return null;
                return (
                  <g data-testid={`speed_advisors_${r.formUid}`}>
                    <text x={bracketX} y={y + 5} fontSize={12} fill={colors.textTertiary}>（</text>
                    {shown.map((m, ai) => {
                      const cx = bracketX + 10 + ai * ADV_STEP + ADV_R;
                      return (
                        <g key={m.formUid}>
                          {m.avatarUrl ? (
                            <g>
                              <clipPath id={`clip-adv-${r.formUid}-${ai}`}>
                                <circle cx={cx} cy={y} r={ADV_R} />
                              </clipPath>
                              <image href={m.avatarUrl} x={cx - ADV_R} y={y - ADV_R} width={ADV_R * 2} height={ADV_R * 2} clipPath={`url(#clip-adv-${r.formUid}-${ai})`} preserveAspectRatio="xMidYMid slice" />
                              <circle cx={cx} cy={y} r={ADV_R} fill="none" stroke={colors.border} strokeWidth={1} />
                            </g>
                          ) : null}
                          <title>{t('speed_line_candidate_title', { name: m.petName, speed: m.speed })}</title>
                        </g>
                      );
                    })}
                    {hidden > 0 && (
                      <text x={bracketX + 10 + shown.length * ADV_STEP + 2} y={y + 5} fontSize={11} fill={colors.textTertiary}>…</text>
                    )}
                    <text x={bracketX + 10 + shown.length * ADV_STEP + (hidden > 0 ? 14 : 4)} y={y + 5} fontSize={12} fill={colors.textTertiary}>）</text>
                  </g>
                );
              })()}
            </g>
          );
        })}
      </svg>
    </div>
  );
}

/** 头像与名称的间距 */
const AVATAR_OFFSET = 6;

