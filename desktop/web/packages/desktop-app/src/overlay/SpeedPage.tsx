// @theme-fixed: 浮窗 HUD 固定深色视觉语境（压在游戏画面上，独立于应用主题；ADR-274 §3.3 overlay 组）
import React, { useMemo, useState } from 'react';
import type { SpeedRow } from './pageModel';
import {
  buildFishboneRows,
  computeEnemyRangeSpan,
  findIntervalMyPets,
  type FishboneEnemyRow,
} from './speedFishbone';
import './speedPage.css';
import { petAvatarUrlByDisplayName, petHeadUrlByPetNameForm } from '@web/data/petCatalog';

/**
 * 悬浮助手 · 速度线页（ADR-436 D5 / CORR-UI-039 · 对齐 Web SpeedLineChart.tsx 第八版定稿）。
 *
 * 形态铁律（彻底取代旧「左1配右1强行凑6对」配对表）：
 * 1. **12 宠（我方+敌方）混排等距、一行只放 1 只精灵**，按真实速度/区间最高速交错降序
 *    （霞光梦境反转为升序，慢者在上）；
 * 2. **中央纯竖线**（无刻度无数字）：
 *    - 我方在左侧：`[头像] [名称] ──蓝色短横线(下方标确定速度)──│`；
 *    - 敌方在右侧：`│──红色短横线── [名称] [头像] (区间内未测我方小头像)`；
 * 3. **点击任意敌方行** → 中线旁拉出红色纵向速度范围粗段（上端=该行最高速，下端精确重合或落区段中点），
 *    并标注区间数值与收窄依据；再点取消或点另一只切换。
 *
 * ✅ 符合 L1-003（纯视图，展开/排序/落点全走 speedFishbone 纯函数）
 */

export interface SpeedPageProps {
  rows: SpeedRow[];
  /** 霞光梦境：速度排序反转（慢者在上）。 */
  dreamland: boolean;
  /** 当前我方/敌方在场槽位（可选，用于标识场上宠物）。 */
  myActiveSlot?: number;
  enemyActiveSlot?: number;
  /**
   * ★ ADR-439 D2（2026-12-01 用户拍板「单一焦点：选中槽为唯一源」）：与推断页共享的**选中**槽。
   * 场上（`*ActiveSlot`）= 细环；选中（本字段）= 粗黄环。旧实现只有场上、且用黄框表示，
   * 用户误以为「有焦点框却不跟随」。
   */
  selectedMySlot?: number;
  selectedEnemySlot?: number;
  /** 保留向后兼容字段（供弹层/tooltip 展示性格/特性/个体依据）。 */
  myNature?: Array<string | undefined>;
  enemyNature?: Array<string | undefined>;
  myTrait?: Array<string | undefined>;
  enemyTrait?: Array<string | undefined>;
  myIv?: Array<string | undefined>;
  enemyIv?: Array<string | undefined>;
  obsBasis?: Array<string | undefined>;
}

const ROW_HEIGHT = 44;
const PAD_TOP = 6;

function PetThumb({ name, form, side, onField, selected }: { name: string; form?: string; side: 'my' | 'en'; onField?: boolean; selected?: boolean }) {
  // RM-UI-030：协议形态精确解析优先（多形态家族名字索引 tie-break 会选错形态），
  // 形态缺席或查无该形态 ⇒ 回落既有名字链。
  const exact = form ? petHeadUrlByPetNameForm(name, form) : null;
  const url = exact ?? petAvatarUrlByDisplayName(name);
  return (
    <span className={`sp-av-fish ${side}${onField ? ' onfield' : ''}${selected ? ' selected' : ''}`}>
      {url ? (
        <img src={url} alt={name} draggable={false} />
      ) : (
        <span className="sp-av-fallback">{name.slice(0, 2) || '?'}</span>
      )}
    </span>
  );
}

export function SpeedPage(props: SpeedPageProps): React.ReactElement {
  const rows = useMemo(
    () => buildFishboneRows(props.rows, props.dreamland),
    [props.rows, props.dreamland],
  );

  // 点击敌方行切换中线速度范围段（默认不强制挡视线；若用户点击则常驻直到再点取消）
  const [selectedEnemyKey, setSelectedEnemyKey] = useState<string | null>(null);

  const selectedIdx = useMemo(() => {
    if (!selectedEnemyKey) return -1;
    return rows.findIndex((r) => r.kind === 'enemy' && r.key === selectedEnemyKey);
  }, [rows, selectedEnemyKey]);

  const selectedEnemy =
    selectedIdx >= 0 && rows[selectedIdx].kind === 'enemy'
      ? (rows[selectedIdx] as FishboneEnemyRow)
      : null;

  const rangeSpan = useMemo(
    () => (selectedIdx >= 0 ? computeEnemyRangeSpan(rows, selectedIdx, props.dreamland, ROW_HEIGHT, PAD_TOP) : null),
    [rows, selectedIdx, props.dreamland],
  );

  const selectedBasis = selectedEnemy
    ? selectedEnemy.obsBasis || props.obsBasis?.[selectedEnemy.slot]
    : undefined;
  const selectedNature = selectedEnemy ? props.enemyNature?.[selectedEnemy.slot] : undefined;
  const selectedTrait = selectedEnemy ? props.enemyTrait?.[selectedEnemy.slot] : undefined;

  return (
    <div className="sp-page" data-testid="speed_page">
      <div className="sp-top">
        <span className="sp-legend">
          <span className="sp-dot my" />
          我方（确定速）
        </span>
        <span className="sp-legend">
          <span className="sp-dot en" />
          敌方（按最高速排）
        </span>
        {props.dreamland && (
          <span className="sp-dream" data-testid="speed_dreamland_badge">
            霞光梦境 · 慢者在上
          </span>
        )}
        <span className="sp-hint">点击敌方看速度区间</span>
      </div>

      <div className="sp-chart-scroll" data-dreamland={props.dreamland ? '1' : '0'}>
        {rows.length === 0 ? (
          <div className="sp-empty">无速度数据（引擎未就绪或名单未到）</div>
        ) : (
          <div className="sp-canvas" style={{ paddingTop: PAD_TOP }}>
            {/* 中央纯竖线（无刻度无数字） */}
            <div className="sp-axis" aria-hidden="true" />

            {/* 选中敌方的中线纵向速度范围粗段 */}
            {selectedEnemy && rangeSpan && (
              <>
                <div
                  className="sp-range-bar"
                  data-testid="speed_enemy_range_bar"
                  style={{ top: rangeSpan.top, height: rangeSpan.height }}
                >
                  <span className="sp-range-cap top" />
                  <span className="sp-range-cap bot" />
                </div>
                <div
                  className="sp-range-lbl"
                  data-testid="speed_enemy_range_label"
                  style={{ top: rangeSpan.centerY }}
                >
                  <div>
                    {selectedEnemy.rangeText}
                    {selectedEnemy.observed ? ' · 已收窄' : ''}
                  </div>
                  {(selectedNature || selectedTrait) && (
                    <small>{[selectedNature, selectedTrait].filter(Boolean).join(' · ')}</small>
                  )}
                  {selectedBasis && <small>{selectedBasis}</small>}
                </div>
              </>
            )}

            {/* 最多 12 只混排等距行：一行只放 1 只精灵 */}
            {rows.map((r) => {
              if (r.kind === 'my') {
                const nat = props.myNature?.[r.slot];
                const tr = props.myTrait?.[r.slot];
                const iv = props.myIv?.[r.slot];
                const tip = [
                  `我方 ${r.name}`,
                  r.fainted ? '已阵亡（置灰沉底，不参与先后手排序）' : '',
                  r.speed != null ? `速度 ${r.speed}` : '速度未知',
                  r.speedEffective != null && r.speedEffective !== r.speed ? `含特性 ${r.speedEffective}` : '',
                  nat ? `性格 ${nat}` : '',
                  tr ? `特性 ${tr}` : '',
                  iv ? `个体 ${iv}` : '',
                ]
                  .filter(Boolean)
                  .join(' · ');
                return (
                  <div
                    className={`sp-fish-row my-row${r.fainted ? ' fainted' : ''}`}
                    key={r.key}
                    data-testid={`speed_my_${r.slot}`}
                    style={{ height: ROW_HEIGHT }}
                    title={tip}
                  >
                    <div className="sp-cell-left">
                      <div className="sp-pet-grp">
                        <PetThumb
                          name={r.name}
                          form={r.form}
                          side="my"
                          onField={props.myActiveSlot === r.slot}
                          selected={props.selectedMySlot === r.slot}
                        />
                        <span className="sp-nm">{r.name}</span>
                      </div>
                      <div className="sp-arm my">
                        <span className="sp-val-under">{r.speedEffective ?? r.speed ?? '?'}</span>
                        {typeof r.bonus === 'number' && r.bonus !== 0 && (
                          <span
                            className="sp-trait-bonus"
                            title={`有效速度 ${r.bonus > 0 ? '+' : ''}${r.bonus}（含特性/增益，配置 ${r.speed ?? '?'}${r.traitName ? `；特性「${r.traitName}」` : ''}）`}
                          >
                            {r.bonus > 0 ? `+${r.bonus}` : r.bonus}
                          </span>
                        )}
                      </div>
                    </div>
                    <div className="sp-cell-right" />
                  </div>
                );
              }

              const isSel = selectedEnemyKey === r.key;
              const advisors = findIntervalMyPets(rows, r.lowV, r.topV).slice(0, 3);
              const tip = `${r.name}${r.fainted ? ' · 已阵亡（置灰沉底，不参与先后手排序）' : ''} 速度区间 ${r.rangeText}${r.observed ? '（已观测收窄）' : ''}${
                r.traitName ? ` · 特性「${r.traitName}」${r.traitBonusText ?? ''}（区间已含）` : ''
              } · 点击${isSel ? '收起' : '展开'}区间段`;

              return (
                <div
                  className={`sp-fish-row en-row${isSel ? ' selected' : ''}${r.fainted ? ' fainted' : ''}`}
                  key={r.key}
                  data-testid={`speed_enemy_${r.slot}`}
                  style={{ height: ROW_HEIGHT }}
                  title={tip}
                  role="button"
                  tabIndex={0}
                  onClick={() => setSelectedEnemyKey((prev) => (prev === r.key ? null : r.key))}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter' || e.key === ' ') {
                      e.preventDefault();
                      setSelectedEnemyKey((prev) => (prev === r.key ? null : r.key));
                    }
                  }}
                >
                  <div className="sp-cell-left" />
                  <div className="sp-cell-right">
                    <div className="sp-arm en" />
                    <div className="sp-pet-grp">
                      <span className="sp-nm">{r.name}</span>
                      <PetThumb
                        name={r.name}
                        form={r.form}
                        side="en"
                        onField={props.enemyActiveSlot === r.slot}
                        selected={props.selectedEnemySlot === r.slot}
                      />
                    </div>
                    {advisors.length > 0 && (
                      <span
                        className="sp-advs"
                        title={`区间内可测速我方：${advisors
                          .map((a) => `${a.name}(${a.speed ?? '?'})`)
                          .join('、')}`}
                      >
                        (
                        {advisors.map((a) => {
                          const u =
                            (a.form ? petHeadUrlByPetNameForm(a.name, a.form) : null) ??
                            petAvatarUrlByDisplayName(a.name);
                          return (
                            <span className="sp-adv-mini" key={a.key}>
                              {u ? <img src={u} alt={a.name} draggable={false} /> : a.name.slice(0, 1)}
                            </span>
                          );
                        })}
                        )
                      </span>
                    )}
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </div>
    </div>
  );
}
