/**
 * 共鸣魔法选择器（图标 pill + 弹出菜单，对齐 Flutter _buildResonanceMagicIconButton）。
 *
 * 2026-10-15 自 TeamEditPage 内联块抽取为共享组件（L2-011 禁止复制粘贴）：
 * 队伍编辑页（队伍级 Team.magicId）与选秀反制配置（DraftBattlePage 队伍级
 * 共鸣魔法）共用同一实现。实际实现效果：
 * - 胶囊按钮：图标 + 名称 + 下拉箭头；未选择显示「共鸣」灰底，选中品牌色淡底 + 边框；
 * - 弹出菜单：首项「不携带」（value=null）+ **已上线**魔法列表（is_released === 1，
 *   对齐 Flutter releasedResonanceMagicListProvider），选中态品牌色标记；
 * - 透明背板点击菜单外任意处收起（对齐 Flutter PopupMenu onCanceled）；
 * - 值语义 = 道具 item_id（104001 等，与 Team.magicId / 阵容码 magicId 同空间）。
 *
 * 分层：components 层纯渲染（L1-003），魔法列表由调用方从 seedDataSource 查出。
 */
import { useState } from 'react';
import { ChevronDown, MinusCircle } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { colors, borderRadius } from '@loyshowdown/shared-ui';
import type { ResonanceMagicData } from '../../data/seedDataSource';
import ResonanceMagicIcon from './ResonanceMagicIcon';

export function ResonanceMagicPicker({
  magics,
  value,
  onChange,
}: {
  /** 可选魔法列表（已上线子集由调用方过滤，或直接传全量——本组件只渲染 is_released === 1） */
  magics: ResonanceMagicData[];
  /** 当前道具 item_id（null = 不携带） */
  value: number | null;
  onChange: (itemId: number | null) => void;
}) {
  const { t } = useTranslation();
  const [menuOpen, setMenuOpen] = useState(false);
  const currentMagic = value != null ? magics.find((m) => m.item_id === value) ?? null : null;
  const releasedMagics = magics.filter((m) => m.is_released === 1);

  return (
    <div style={{ position: 'relative' }}>
      <button
        type="button"
        data-testid="magic_select"
        onClick={() => setMenuOpen((v) => !v)}
        style={{
          display: 'inline-flex',
          alignItems: 'center',
          gap: 4,
          padding: '4px 10px',
          borderRadius: borderRadius.xl,
          border: `1px solid ${currentMagic ? colors.primary : colors.border}`,
          background: currentMagic ? `${colors.primary}1a` : colors.surfaceSecondary,
          fontSize: 11,
          fontWeight: currentMagic ? 600 : 400,
          color: currentMagic ? colors.primary : colors.textSecondary,
          cursor: 'pointer',
        }}
      >
        <ResonanceMagicIcon magic={currentMagic} size={24} />
        {currentMagic ? currentMagic.name : t('team_edit_magic_label')}
        <ChevronDown size={14} color={currentMagic ? colors.primary : colors.textTertiary} />
      </button>
      {menuOpen && (
        <>
          {/* 透明背板：点击菜单外任意处收起（对齐 Flutter PopupMenu onCanceled） */}
          <div style={{ position: 'fixed', inset: 0, zIndex: 90 }} onClick={() => setMenuOpen(false)} />
          <div
            data-testid="magic_menu"
            style={{
              position: 'absolute',
              top: 'calc(100% + 4px)',
              right: 0,
              minWidth: 168,
              maxHeight: 280,
              overflowY: 'auto',
              background: colors.surface,
              border: `1px solid ${colors.border}`,
              borderRadius: borderRadius.lg,
              boxShadow: '0 8px 24px rgba(0,0,0,0.12)', /* @theme-fixed: 浮层投影（固定深度，不随主题） */
              padding: 4,
              zIndex: 91,
            }}
          >
            {/* 不携带（对齐 Flutter 「不携带」项；选中态 = 品牌色 + 加粗） */}
            <button
              type="button"
              data-testid="magic_option_none"
              onClick={() => {
                onChange(null);
                setMenuOpen(false);
              }}
              style={{
                display: 'flex',
                alignItems: 'center',
                gap: 8,
                width: '100%',
                padding: '8px 10px',
                border: 'none',
                background: 'none',
                borderRadius: borderRadius.md,
                fontSize: 13,
                fontWeight: currentMagic == null ? 600 : 400,
                color: currentMagic == null ? colors.primary : colors.text,
                cursor: 'pointer',
                textAlign: 'left',
              }}
            >
              <MinusCircle size={16} color={colors.textTertiary} />
              {t('team_edit_magic_none')}
            </button>
            {/* 已上线魔法列表（is_released=1，对齐 Flutter releasedResonanceMagicListProvider） */}
            {releasedMagics.map((m) => {
              const isSelected = value === m.item_id;
              return (
                <button
                  type="button"
                  key={m.item_id}
                  data-testid="magic_option_item"
                  onClick={() => {
                    onChange(m.item_id);
                    setMenuOpen(false);
                  }}
                  style={{
                    display: 'flex',
                    alignItems: 'center',
                    gap: 8,
                    width: '100%',
                    padding: '8px 10px',
                    border: 'none',
                    background: 'none',
                    borderRadius: borderRadius.md,
                    fontSize: 13,
                    fontWeight: isSelected ? 600 : 400,
                    color: isSelected ? colors.primary : colors.text,
                    cursor: 'pointer',
                    textAlign: 'left',
                  }}
                >
                  <ResonanceMagicIcon magic={m} size={20} />
                  {m.name}
                </button>
              );
            })}
          </div>
        </>
      )}
    </div>
  );
}

export default ResonanceMagicPicker;
