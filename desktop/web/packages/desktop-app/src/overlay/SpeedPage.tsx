// @theme-fixed: 浮窗 HUD 固定深色视觉语境（压在游戏画面上，独立于应用主题；ADR-274 §3.3 overlay 组）
import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { SpeedRow } from './pageModel';
import './speedPage.css';
// 2026-11-13 局8：头像真图（此前只有首字占位，与推断页同一根）。
import { petAvatarUrlByDisplayName } from '@web/data/petCatalog';

/**
 * 悬浮助手 · 速度线页（ADR-206 D3 · B4 · Windows 形态）。
 *
 * 纯视图：行数据由主窗装配（`assistantBattleMirror.buildSpeedPage` → DTO `speedPage`），
 * 区间全部来自引擎 E8 导出（理论枚举 + 信念收窄），本组件**不做任何速度推算**。
 *
 * 还原用户定稿图的三条硬规则（2026-10-28）：
 * 1. **严格左=我方 / 右=敌方**，两列紧邻且横向位置固定（不铺到面板两侧），中间一条虚线；
 * 2. 同一行两个头像**纵向错位**（快者顶格、慢者下压；霞光梦境反转错位方向），
 *    行内不写速度数值；
 * 3. `（我方名、敌方名）` 跟在敌方头像右侧、与敌方同一水平线（随敌方一起错位）。
 */

export type SpeedSort = 'uncertain' | 'speed';

export interface SpeedPageProps {
  rows: SpeedRow[];
  /** 霞光梦境：错位方向反转（引擎只在 resolve_skill_order 反转速度层）。 */
  dreamland: boolean;
  /** 我方逐槽性格（展示在二级窗；缺省 = 未带入）。 */
  myNature?: Array<string | undefined>;
  /** 敌方逐槽性格假设（引擎当前值，展示标注「推断」）。 */
  enemyNature?: Array<string | undefined>;
  /** 双方逐槽特性名（E9 随行）。 */
  myTrait?: Array<string | undefined>;
  enemyTrait?: Array<string | undefined>;
  /** 我方逐槽个体文案（带入队可给；敌方恒缺省，引擎不透 IV）。 */
  myIv?: Array<string | undefined>;
  enemyIv?: Array<string | undefined>;
  /** 逐槽观察依据（如「已收窄 104~120」）。 */
  obsBasis?: Array<string | undefined>;
}

const SORT_KEY = 'loyshowdown_desktop_assistant.overlay.speedSort';

function readSort(): SpeedSort {
  try {
    const v = localStorage.getItem(SORT_KEY);
    return v === 'speed' ? 'speed' : 'uncertain';
  } catch {
    return 'uncertain';
  }
}

/** 敌方最终区间（收窄优先）：0/0 或缺失 = 未揭示。 */
function enemyRange(row: SpeedRow): { min: number; max: number } | null {
  const min = row.enemyObsMin ?? row.enemyTheoryMin;
  const max = row.enemyObsMax ?? row.enemyTheoryMax;
  if (max <= 0) return null;
  return { min, max };
}

export function SpeedPage(props: SpeedPageProps): React.ReactElement {
  const [sort, setSort] = useState<SpeedSort>(readSort);
  const [focus, setFocus] = useState<{ side: 'my' | 'enemy'; slot: number } | null>(null);
  const [popDrag, setPopDrag] = useState<{ x: number; y: number } | null>(null);
  const rowRefs = useRef<Map<string, HTMLDivElement>>(new Map());

  const ordered = useMemo(() => {
    const rows = props.rows.slice();
    if (sort === 'speed') {
      rows.sort((a, b) => {
        const av = a.mySpeed ?? enemyRange(a)?.max ?? 0;
        const bv = b.mySpeed ?? enemyRange(b)?.max ?? 0;
        return bv - av;
      });
      return rows;
    }
    // 默认「先手不确定优先」：不确定在前，其次按与对方区间的距离（越小越前），最后确定快的在前。
    const gapOf = (r: SpeedRow): number => {
      const e = enemyRange(r);
      if (r.mySpeed == null || !e) return Number.POSITIVE_INFINITY;
      if (r.mySpeed >= e.min && r.mySpeed <= e.max) return 0;
      return r.mySpeed > e.max ? r.mySpeed - e.max : e.min - r.mySpeed;
    };
    rows.sort((a, b) => {
      if (a.uncertain !== b.uncertain) return a.uncertain ? -1 : 1;
      const ga = gapOf(a);
      const gb = gapOf(b);
      if (ga !== gb) return ga - gb;
      return (b.mySpeed ?? 0) - (a.mySpeed ?? 0);
    });
    return rows;
  }, [props.rows, sort]);

  // FLIP：重排后把行从旧位置平移回位（300ms）；尊重 prefers-reduced-motion。
  const prevTops = useRef<Map<string, number>>(new Map());
  useEffect(() => {
    const reduce =
      typeof window.matchMedia === 'function' &&
      window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    const next = new Map<string, number>();
    rowRefs.current.forEach((el, key) => {
      const top = el.getBoundingClientRect().top;
      next.set(key, top);
      const before = prevTops.current.get(key);
      if (!reduce && before != null && Math.abs(before - top) > 1) {
        const dy = before - top;
        el.animate(
          [{ transform: `translateY(${dy}px)` }, { transform: 'translateY(0)' }],
          { duration: 300, easing: 'cubic-bezier(.2,.7,.2,1)' },
        );
      }
    });
    prevTops.current = next;
  }, [ordered, props.dreamland]);

  const toggleSort = useCallback(() => {
    const next: SpeedSort = sort === 'uncertain' ? 'speed' : 'uncertain';
    setSort(next);
    try {
      localStorage.setItem(SORT_KEY, next);
    } catch {
      /* localStorage 不可用：本次会话内仍生效 */
    }
  }, [sort]);

  const focusedRow = focus ? props.rows.find((r) => r[focus.side === 'my' ? 'myIdx' : 'enemyIdx'] === focus.slot) ?? null : null;
  const popOffsets = useMemo(() => {
    if (!focus || !focusedRow) return null;
    // 二级窗：我方在左半、敌方在右半（避免盖住被点头像），纵向贴该行并夹在 body 内。
    return { x: focus.side === 'my' ? 6 : 200, y: popDrag?.y ?? 0 };
  }, [focus, focusedRow, popDrag]);

  return (
    <div className="sp-page" data-testid="speed_page">
      <div className="sp-head">
        <span className="sp-title">速度线 · 谁先手</span>
        {props.dreamland && <span className="sp-dream">霞光梦境 · 技能先手反转</span>}
        <span className="sp-flex" />
        <button
          className="sp-sort"
          data-testid="speed_sort_toggle"
          onClick={toggleSort}
          title={sort === 'uncertain' ? '当前：先手不确定优先（点按切速度降序）' : '当前：速度降序（点按切不确定优先）'}
        >
          {sort === 'uncertain' ? '不确定优先' : '速度降序'}
        </button>
      </div>

      <div className="sp-body" data-dreamland={props.dreamland ? '1' : '0'}>
        {ordered.length === 0 && <div className="sp-empty">无速度数据（引擎未就绪或名单未到）</div>}
        {ordered.map((row) => {
          const e = enemyRange(row);
          // 错位：我方快 → 我上敌下；不确定 → 两者靠近；梦境反转上下方向。
          const cmp = row.uncertain || !e || row.mySpeed == null
            ? 0
            : row.mySpeed > e.max
              ? 1
              : row.mySpeed < e.min
                ? -1
                : 0;
          const dir = props.dreamland ? -cmp : cmp;
          const myStyle = dir > 0 ? { transform: 'translateY(-9px)' } : dir < 0 ? { transform: 'translateY(9px)' } : undefined;
          const enStyle = dir > 0 ? { transform: 'translateY(9px)' } : dir < 0 ? { transform: 'translateY(-9px)' } : undefined;
          const key = `${row.myIdx}-${row.enemyIdx}`;
          const mySel = focus?.side === 'my' && focus.slot === row.myIdx;
          const enSel = focus?.side === 'enemy' && focus.slot === row.enemyIdx;
          return (
            <div
              className="sp-row"
              key={key}
              data-uncertain={row.uncertain ? '1' : '0'}
              ref={(el) => {
                if (el) rowRefs.current.set(key, el);
                else rowRefs.current.delete(key);
              }}
            >
              <div className="sp-col sp-col-my" style={myStyle}>
                <button
                  className={`sp-avatar${mySel ? ' sel' : ''}`}
                  data-testid={`speed_my_${row.myIdx}`}
                  onClick={() => {
                    setFocus(mySel ? null : { side: 'my', slot: row.myIdx });
                    setPopDrag(null);
                  }}
                  title={`我方 ${row.myName}${row.mySpeed != null ? ` · 速度 ${row.mySpeed}` : ' · 速度未知'}`}
                >
                  {petAvatarUrlByDisplayName(row.myName) ? (
                    <img
                      src={petAvatarUrlByDisplayName(row.myName) as string}
                      alt=""
                      draggable={false}
                      style={{ width: '100%', height: '100%', objectFit: 'contain', borderRadius: '50%' }}
                    />
                  ) : (
                    row.myName.slice(0, 2) || '?'
                  )}
                </button>
              </div>
              <div className="sp-guide" />
              <div className="sp-col sp-col-en" style={enStyle}>
                <button
                  className={`sp-avatar en${enSel ? ' sel' : ''}`}
                  data-testid={`speed_en_${row.enemyIdx}`}
                  onClick={() => {
                    setFocus(enSel ? null : { side: 'enemy', slot: row.enemyIdx });
                    setPopDrag(null);
                  }}
                  title={`敌方 ${row.enemyName}${e ? ` · ${e.min}~${e.max}` : ' · 未揭示'}`}
                >
                  {petAvatarUrlByDisplayName(row.enemyName) ? (
                    <img
                      src={petAvatarUrlByDisplayName(row.enemyName) as string}
                      alt=""
                      draggable={false}
                      style={{ width: '100%', height: '100%', objectFit: 'contain', borderRadius: '50%' }}
                    />
                  ) : (
                    row.enemyName.slice(0, 2) || '?'
                  )}
                </button>
                <span className="sp-names">
                  （{row.myName || '?'}
                  {row.mySpeed != null ? ` ${row.mySpeed}` : ''}、
                  {row.enemyName || '?'}
                  {row.enemyObsMin != null && row.enemyObsMax != null
                    ? ` ${row.enemyObsMin}~${row.enemyObsMax}`
                    : row.enemyTheoryMax > 0
                      ? ` ${row.enemyTheoryMin}~${row.enemyTheoryMax}`
                      : ''}
                  ）
                  {row.uncertain && <b className="sp-q" title="先手不确定：你的速度落在对方区间内">?</b>}
                </span>
              </div>
            </div>
          );
        })}
      </div>

      {focusedRow && popOffsets && (
        <div
          className="sp-pop"
          data-testid="speed_popover"
          style={{ left: popDrag ? popOffsets.x : undefined, top: popDrag ? popOffsets.y : undefined }}
          onPointerDown={(e) => {
            const el = e.currentTarget;
            const startX = e.clientX;
            const startY = e.clientY;
            const parent = el.parentElement;
            const parentRect = parent?.getBoundingClientRect();
            const rect = el.getBoundingClientRect();
            const baseX = rect.left - (parentRect?.left ?? 0);
            const baseY = rect.top - (parentRect?.top ?? 0);
            const move = (ev: PointerEvent): void => {
              const maxX = Math.max(0, (parentRect?.width ?? 0) - rect.width - 4);
              const maxY = Math.max(0, (parentRect?.height ?? 0) - rect.height - 4);
              setPopDrag({
                x: Math.min(maxX, Math.max(4, baseX + (ev.clientX - startX))),
                y: Math.min(maxY, Math.max(4, baseY + (ev.clientY - startY))),
              });
            };
            const up = (): void => {
              window.removeEventListener('pointermove', move);
              window.removeEventListener('pointerup', up);
            };
            window.addEventListener('pointermove', move);
            window.addEventListener('pointerup', up);
          }}
        >
          <SpeedPopover
            row={focusedRow}
            side={focus!.side}
            dreamland={props.dreamland}
            myNature={props.myNature?.[focusedRow.myIdx]}
            enemyNature={props.enemyNature?.[focusedRow.enemyIdx]}
            myTrait={props.myTrait?.[focusedRow.myIdx]}
            enemyTrait={props.enemyTrait?.[focusedRow.enemyIdx]}
            myIv={props.myIv?.[focusedRow.myIdx]}
            enemyIv={props.enemyIv?.[focusedRow.enemyIdx]}
            obsBasis={props.obsBasis?.[focusedRow.enemyIdx] ?? focusedRow.obsBasis ?? undefined}
            onClose={() => {
              setFocus(null);
              setPopDrag(null);
            }}
          />
        </div>
      )}
    </div>
  );
}

/** 区间条：灰=理论区间，橙=已收窄区间，竖线=我方速度（ADR-206 D3 遗留项）。 */
function RangeBar(props: {
  theoryMin: number;
  theoryMax: number;
  obsMin: number | null;
  obsMax: number | null;
  mySpeed: number | null;
}): React.ReactElement | null {
  const { theoryMin, theoryMax, obsMin, obsMax, mySpeed } = props;
  if (theoryMax <= 0) return null;
  const lo = Math.min(theoryMin, obsMin ?? theoryMin, mySpeed ?? theoryMin);
  const hi = Math.max(theoryMax, obsMax ?? theoryMax, mySpeed ?? theoryMax);
  const pad = Math.max(1, (hi - lo) * 0.06);
  const from = lo - pad;
  const span = Math.max(1, hi - lo + pad * 2);
  const pct = (v: number): string => `${(((v - from) / span) * 100).toFixed(2)}%`;
  return (
    <div className="sp-rng-wrap">
      <div className="sp-rng" data-testid="speed_range_bar">
        <i
          className="theory"
          style={{ left: pct(theoryMin), width: pct(theoryMax - theoryMin) }}
          title={`理论区间 ${theoryMin}~${theoryMax}`}
        />
        {obsMin != null && obsMax != null && (
          <b
            className="obs"
            style={{ left: pct(obsMin), width: pct(Math.max(obsMax - obsMin, 1)) }}
            title={`已收窄 ${obsMin}~${obsMax}`}
          />
        )}
        {mySpeed != null && <u className="me" style={{ left: pct(mySpeed) }} title={`我方 ${mySpeed}`} />}
      </div>
      <div className="sp-rng-legend">
        理论 {theoryMin}~{theoryMax}
        {obsMin != null && obsMax != null ? ` · 收窄 ${obsMin}~${obsMax}` : ''}
        {mySpeed != null ? ` · 你 ${mySpeed}` : ''}
      </div>
    </div>
  );
}

interface PopoverProps {
  row: SpeedRow;
  side: 'my' | 'enemy';
  dreamland: boolean;
  myNature?: string;
  enemyNature?: string;
  myTrait?: string;
  enemyTrait?: string;
  myIv?: string;
  enemyIv?: string;
  obsBasis?: string;
  onClose: () => void;
}

/** 二级窗四段：大号速度 → 与对位比较 → 性格/个体 → 特性与依据。 */
function SpeedPopover(props: PopoverProps): React.ReactElement {
  const { row } = props;
  const e = enemyRange(row);
  const my = row.mySpeed;
  let compare = '数据不足';
  if (my != null && e) {
    if (row.uncertain) compare = `不确定（你的 ${my} 落在对方 ${e.min}~${e.max} 内）`;
    else if (my > e.max) compare = `你先手：快 ${my - e.max}${row.enemyObsMax != null ? '（按已收窄上界）' : '（按理论上界）'}`;
    else compare = `对方先手：慢 ${e.min - my}${row.enemyObsMin != null ? '（按已收窄下界）' : '（按理论下界）'}`;
  }
  const main = props.side === 'my' ? (my != null ? `${my}` : '?') : e ? `${e.min}~${e.max}` : '?';
  const mainSub = props.side === 'my' ? '确定速度（性格+个体+培养）' : '敌方速度区间（引擎推算）';
  return (
    <>
      <div className="sp-pop-head">
        <span className="sp-grip">⠿</span>
        <b>{props.side === 'my' ? row.myName : row.enemyName}</b>
        <span className="sp-tag">{props.side === 'my' ? '我方' : '敌方'}</span>
        <span className="sp-flex" />
        <button className="sp-x" onClick={props.onClose} aria-label="关闭">×</button>
      </div>
      <div className="sp-big">
        {main}
        <small>{mainSub}</small>
      </div>
      {props.side === 'enemy' && (
        <RangeBar
          theoryMin={row.enemyTheoryMin}
          theoryMax={row.enemyTheoryMax}
          obsMin={row.enemyObsMin ?? null}
          obsMax={row.enemyObsMax ?? null}
          mySpeed={row.mySpeed ?? null}
        />
      )}
      <div className="sp-line">对位比较：{compare}</div>
      <div className="sp-line">
        性格：{props.side === 'my'
          ? (props.myNature ?? '未带入（按满个体/中性）')
          : `${props.enemyNature ?? '未知'}（推断）`}
      </div>
      <div className="sp-line">
        个体：{props.side === 'my' ? (props.myIv ?? '未带入（按满个体）') : (props.enemyIv ?? '不可得（引擎不透 IV）')}
      </div>
      <div className="sp-line">
        特性：{props.side === 'my' ? (props.myTrait ?? '—') : (props.enemyTrait ?? '按形态绑定')}
      </div>
      {props.obsBasis && <div className="sp-line dim">依据：{props.obsBasis}</div>}
      <div className="sp-foot">
        {props.dreamland
          ? '霞光梦境：只反转速度层（技能先手）；应对成功与换人先后不反转。'
          : '区间=性格/个体不确定性；「已收窄」来自先手观测（越打越窄）。'}
      </div>
    </>
  );
}
