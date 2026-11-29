/**
 * 配队编辑页 6 槽精灵卡网格（ADR-380）。
 *
 * 列数按**容器宽**分级（3/2/1，`teamCardColumns`），不用窗口宽：页面正文被
 * `ResponsiveLayout` 限宽 + 有内边距，按窗口判会多算一列把卡片裁掉。
 * 拖拽/选中/空槽/随机槽语义完全沿用页面原有 handler（仅入口从方头像换成整卡）。
 *
 * ✅ 符合 L1-006（数据驱动自适应）、L1-007/008（令牌）、L2-004（列数判定纯函数）
 */
import { memo, useCallback, useMemo, useRef, useState, type RefObject } from 'react';
import type { SortableItemBinding } from '../../hooks/useSortableDrag';
import { teamCard, useMediaQuery, useResponsive } from '@loyshowdown/shared-ui';
import type { PetFamily } from '../../data/petCatalog';
import type { SkillEntry } from '../../data/skillCatalog';
import type { Team } from '../../data/teamStore';
import type { PetPositionResult } from '../../core/petPosition';
import { teamCardColumns } from '../../core/teamCardLayout';
import { TeamSlotCard } from './TeamSlotCard';

export interface TeamSlotCardGridProps {
  team: Team;
  families: PetFamily[];
  skillMap: Map<number, SkillEntry>;
  /** 与 team.slots 等长：空槽为 null */
  slotPositions: Array<PetPositionResult | null>;
  selectedIndex: number | null;
  rowRef: RefObject<HTMLDivElement | null>;
  /** 共享拖拽原语绑定（ADR-386）：固定槽位 id → 指针/键盘绑定 */
  getSlotBinding: (index: number) => SortableItemBinding;
  /** 拖拽落点下标（null = 未拖拽） */
  overIndex: number | null;
  /** 当前拖拽的槽位 id（`slot-N`；用于排除源槽高亮） */
  draggingId: string | null;
  /** 卡片展开态（2026-11-24 账号偏好单源，与阵容广场互通；缺省 true） */
  expanded?: boolean;
  onSlotClick: (index: number) => void;
  onSkillHoverStart: (skill: SkillEntry) => void;
  onSkillHoverEnd: () => void;
  onSkillSelect: (skill: SkillEntry) => void;
  t: (key: string, options?: Record<string, unknown>) => string;
}

function TeamSlotCardGridImpl({
  team,
  families,
  skillMap,
  slotPositions,
  selectedIndex,
  rowRef,
  getSlotBinding,
  overIndex,
  draggingId,
  expanded = true,
  onSlotClick,
  onSkillHoverStart,
  onSkillHoverEnd,
  onSkillSelect,
  t,
}: TeamSlotCardGridProps) {
  /**
   * 容器宽：本地 callback ref 测量（挂载即量 + ResizeObserver 跟随）。
   * 不直接用 shared-ui `useContainerWidth`：该 hook 的 layout effect 只跑一次，若首帧 ref
   * 尚未挂上就永久测不到（React 19 边界实测），网格会一直用默认 2 列。
   */
  const [gridWidth, setGridWidth] = useState<number | null>(null);
  const observerRef = useRef<ResizeObserver | null>(null);
  const measureRef = useCallback((node: HTMLDivElement | null) => {
    observerRef.current?.disconnect();
    observerRef.current = null;
    if (!node) {
      setGridWidth(null);
      return;
    }
    setGridWidth(node.clientWidth > 0 ? node.clientWidth : null);
    requestAnimationFrame(() => {
      if (node.isConnected) setGridWidth(node.clientWidth > 0 ? node.clientWidth : null);
    });
    if (typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver((entries) => {
      const next = entries[0]?.contentRect.width ?? 0;
      setGridWidth(next > 0 ? next : null);
    });
    observer.observe(node);
    observerRef.current = observer;
  }, []);

  /** 容器宽未测得（后台标签 rAF/RO 被节流 / 首帧隐藏）时按窗口档位兜底，避免默认 2 列在桌面错排 */
  const { isDesktop } = useResponsive();
  const ultraNarrow = useMediaQuery('(max-width: 340px)');
  const fallbackColumns = isDesktop ? 3 : ultraNarrow ? 1 : 2;
  const columns = gridWidth != null ? teamCardColumns(gridWidth) : fallbackColumns;
  const familyById = useMemo(() => new Map(families.map((f) => [f.id, f])), [families]);

  return (
    /* 外层负责测量宽度；内层网格保留 rowRef 供拖拽换算槽位中心。 */
    <div ref={measureRef}>
      <div
        ref={rowRef}
        data-testid="slots_card"
        style={{
          display: 'grid',
          gridTemplateColumns: `repeat(${columns}, minmax(0, 1fr))`,
          gap: teamCard.cardGap,
          alignItems: 'stretch',
        }}
      >
        {team.slots.map((slot, index) => (
          <TeamSlotCard
            // 固定槽位：DOM 节点按位置复用，换位只改槽内精灵（源槽半透明 / 落点高亮由原语维护）
            key={index}
            slot={slot}
            index={index}
            family={slot.pet ? familyById.get(slot.pet.familyId) : undefined}
            skillMap={skillMap}
            position={slotPositions[index] ?? null}
            selected={selectedIndex === index}
            isDropTarget={overIndex === index && draggingId !== `slot-${index}`}
            dragBinding={getSlotBinding(index)}
            containerWidth={gridWidth ?? 0}
            expanded={expanded}
            onClick={onSlotClick}
            onSkillHoverStart={onSkillHoverStart}
            onSkillHoverEnd={onSkillHoverEnd}
            onSkillSelect={onSkillSelect}
            t={t}
          />
        ))}
      </div>
    </div>
  );
}
export const TeamSlotCardGrid = memo(TeamSlotCardGridImpl);
