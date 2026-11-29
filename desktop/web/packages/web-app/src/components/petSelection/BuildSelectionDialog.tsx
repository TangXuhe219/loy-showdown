/**
 * 独立配置选择弹层（「使用已有配置」二级列表）——「选择精灵」弹层的二级视图。
 *
 * 背景（用户口径 2026-09-14）：「使用已有配置」入口统一放在「选择精灵」弹层内
 * （对齐 Flutter `pet_selection_dialog.dart` 的 `onPickExistingBuild` 工具行按钮），
 * 点击后弹出已有独立配置列表，且列表需支持**搜索 + 属性筛选**
 * （Flutter `team_edit_page.dart#_showUseExistingPicker` 仅列精灵名/性格/技能数，
 * 本组件按用户口径增强搜索与属性筛选）。
 *
 * 复用：TeamEditPage（复制进队伍槽位，与原配置互不影响）+ PetBuildEditPage
 * （整体载入为当前编辑配置）共用，消除两处重复实现（L2-011）。
 *
 * ✅ 符合 L1-003（UI 仅渲染，数据由调用方经 store 传入）、L1-007（样式取 tokens）、
 *    L2-008（组件 ≤200 行）、L2-011（组件复用）、L3-005（Modal 带 Escape/焦点陷阱）、
 *    UI §1.3（属性色不用于 UI 装饰）、UI §3.3（属性筛选用 TypeIcon + 中文名）
 */
import { useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { colors, spacing, Modal, EmptyState, PetAvatar, borderRadius } from '@loyshowdown/shared-ui';
import { petAvatarUrlBySlot } from '../../data/petCatalog';
import { filterItems } from '../../core/search/searchCore';
import { usePetFamilyMap } from '../../hooks/usePetFamilyMap';
import type { PetBuild } from '../../data/petBuildStore';
import { TypeFilterChips } from './TypeFilterChips';

export interface BuildSelectionDialogProps {
  open: boolean;
  /** 已有独立配置列表（调用方从 petBuildStore 载入） */
  builds: PetBuild[];
  onSelect: (b: PetBuild) => void;
  onClose: () => void;
  /** i18n key：标题（阵容页 = 选择独立配置） */
  titleKey: string;
  /** i18n key：空态（无配置 / 无匹配结果共用） */
  emptyKey: string;
  /** i18n key：搜索占位 */
  searchPlaceholderKey: string;
  /** i18n key：「清除属性」 */
  clearTypesKey: string;
}

export function BuildSelectionDialog({
  open,
  builds,
  onSelect,
  onClose,
  titleKey,
  emptyKey,
  searchPlaceholderKey,
  clearTypesKey,
}: BuildSelectionDialogProps): React.ReactElement {
  const { t } = useTranslation();
  /** 家族字典（配置头像形态级解析用；P0 修「头像串形态」） */
  const familyById = usePetFamilyMap();
  const [q, setQ] = useState('');
  const [typeFilter, setTypeFilter] = useState<Set<string>>(new Set());

  const filtered = useMemo(() => {
    // 属性筛选：配置记录的主属性（petBuildStore.PetBuild.type，英文枚举名）
    const typed = builds.filter((b) => typeFilter.size === 0 || typeFilter.has(b.type));
    // 统一搜索核心（ADR-121）：字段=精灵名/配置描述，口径与全应用一致（空查询返回原列表）
    return filterItems(typed, q, (b) => [b.petName, b.description]);
  }, [builds, q, typeFilter]);

  const toggleType = (tp: string) => {
    setTypeFilter((prev) => {
      const next = new Set(prev);
      if (next.has(tp)) next.delete(tp);
      else next.add(tp);
      return next;
    });
  };

  return (
    <Modal open={open} onClose={onClose} title={t(titleKey)} maxWidth={480}>
      {/* 固定头（搜索 + 属性筛选）+ 独立滚动列表 */}
      <input
        type="search"
        autoFocus
        placeholder={t(searchPlaceholderKey)}
        value={q}
        onChange={(e) => setQ(e.target.value)}
        style={{
          width: '100%',
          padding: '8px 12px',
          borderRadius: borderRadius.r10,
          border: `1px solid ${colors.border}`,
          // 暗色主题显式底色（同类扫描修复，2026-11-07：暗色下 UA 默认白底 + 白字不可读）
          background: colors.surface,
          fontSize: 13,
          color: colors.text,
          outline: 'none',
          boxSizing: 'border-box',
        }}
      />

      <TypeFilterChips
        selected={typeFilter}
        onToggle={toggleType}
        onClear={() => setTypeFilter(new Set())}
        clearLabel={t(clearTypesKey)}
      />

      <div style={{ maxHeight: '56vh', overflowY: 'auto', marginTop: spacing.md }}>
        {filtered.length === 0 ? (
          <EmptyState title={t(emptyKey)} style={{ padding: spacing.lg }} />
        ) : (
          filtered.map((b) => (
            <button
              key={b.id}
              type="button"
              data-testid="build_opt"
              onClick={() => onSelect(b)}
              style={{
                width: '100%',
                display: 'flex',
                alignItems: 'center',
                gap: 10,
                padding: 10,
                borderRadius: borderRadius.r10,
                border: `1px solid ${colors.border}`,
                background: colors.surfaceSecondaryStrong,
                cursor: 'pointer',
                marginBottom: spacing.sm,
                textAlign: 'left',
              }}
            >
              <PetAvatar
                name={b.petName}
                size={34}
                // 形态级精确解析（P0 修「头像串形态」）：配置持有 petId + formId，按形态取头像
                src={petAvatarUrlBySlot(familyById, { familyId: b.petId, formId: b.formId, name: b.petName }) ?? undefined}
              />
              <div style={{ flex: 1, minWidth: 0 }}>
                <div style={{ fontSize: 14, fontWeight: 600, color: colors.text }}>{b.petName}</div>
                <div style={{ fontSize: 12, color: colors.textSecondary }}>
                  {b.nature ?? t('team_edit_not_selected')} · {t('team_edit_skill')} {b.skills.length}/4
                </div>
              </div>
            </button>
          ))
        )}
      </div>
    </Modal>
  );
}
