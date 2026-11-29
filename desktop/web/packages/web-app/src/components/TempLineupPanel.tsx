/**
 * 临时阵容管理面板（对齐 Flutter lib/widgets/temp_lineup_sheet.dart，图鉴快捷加阵容）
 *
 * 两种使用场景（与 Flutter 同构）：
 * 1. 精灵详情页：TempLineupModal 模态弹窗（遮罩点击关闭，无图钉/关闭按钮）
 * 2. 精灵图鉴列表页：TempLineupPanel 直接内嵌为悬浮覆盖层，
 *    默认固定（pinned=true），显示图钉按钮 + 关闭按钮
 *
 * 去编辑行为（对齐 Flutter _goToEdit + 2026-08-13 竞态修复）：
 * 先构造扫描交接（saveScanHandoff，TeamEditPage /teams/new 静默预填）→
 * 关闭面板 → 清空临时阵容（草稿消费语义）→ 跳转。name 传空串
 * （TeamEditPage 回退默认名，对齐 Flutter Team(name: '') 让用户填）。
 *
 * 头像三级回退（对齐 PetAvatarSlot）：高清/标准头像 → 立绘缩略图 → 首字占位。
 * 条目持久化为轻字段，渲染时从图鉴目录重建形态对象（对齐 Flutter「等图鉴就绪
 * 后按 formUid 重建」；图鉴更新导致 formId 失配时回退首字占位，不中断）。
 *
 * ✅ 符合 L1-005（UI 经状态容器取数）、L1-003（纯展示+回调）、L1-007/008（tokens）
 */
import { useEffect, useMemo, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import { BookMarked, Pencil, Pin, Trash2, X } from 'lucide-react';
import { colors, spacing, borderRadius } from '@loyshowdown/shared-ui';
import { loadPetCatalog, petHeadUrl, type PetFamily, type PetFormEntry } from '../data/petCatalog';
import {
  TEMP_LINEUP_MAX_SIZE,
  useTemporaryLineupStore,
} from '../data/temporaryLineupStore';
import { saveScanHandoff } from '../data/teamStore';
import { PetSpriteImage } from './PetSpriteImage';

/** 可删除的小头像（36×36 + 右上红色删除叉，对齐 _buildDeletableAvatar） */
function DeletableAvatar({
  familyName,
  form,
  onRemove,
}: {
  familyName: string;
  form: PetFormEntry | null;
  onRemove: () => void;
}) {
  const headUrl = form ? petHeadUrl(familyName, form) : null;
  return (
    <div style={{ position: 'relative', width: 36, height: 44, flexShrink: 0 }}>
      {/* 小头像（底部对齐，上方留删除叉空间） */}
      <div
        style={{
          position: 'absolute',
          bottom: 0,
          left: 0,
          width: 36,
          height: 36,
          borderRadius: borderRadius.md,
          overflow: 'hidden',
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'center',
          background: colors.surfaceSecondary,
        }}
        title={form?.petName}
      >
        {form ? (
          headUrl ? (
            <img src={headUrl} alt={form.petName} loading="lazy" style={{ width: '100%', height: '100%', objectFit: 'cover' }} />
          ) : (
            <PetSpriteImage familyName={familyName} form={form} preferThumb fallbackBg={colors.surfaceSecondary} />
          )
        ) : (
          <span style={{ fontSize: 14, fontWeight: 700, color: colors.textTertiary }}>?</span>
        )}
      </div>
      {/* 上方删除叉（16px 红色圆形 + 白描边，对齐 _buildDeletableAvatar 删除叉） */}
      <button
        type="button"
        aria-label="remove"
        onClick={onRemove}
        style={{
          position: 'absolute',
          top: -4,
          right: -4,
          width: 16,
          height: 16,
          borderRadius: '50%',
          border: `1.5px solid ${colors.surface}`,
          background: colors.error,
          color: '#FFFFFF',
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'center',
          cursor: 'pointer',
          padding: 0,
        }}
      >
        <X size={10} strokeWidth={3} />
      </button>
    </div>
  );
}

/** 底部操作按钮（主按钮 / 危险按钮 / 禁用态三视觉，对齐 _ActionButton） */
function ActionButton({
  label,
  icon,
  enabled,
  primary,
  destructive,
  onClick,
}: {
  label: string;
  icon: React.ReactNode;
  enabled: boolean;
  primary?: boolean;
  destructive?: boolean;
  onClick?: () => void;
}) {
  const bg = !enabled ? colors.surfaceSecondaryStrong : primary ? colors.primary : colors.surface;
  const fg = !enabled ? colors.textTertiary : primary ? '#FFFFFF' : destructive ? colors.error : colors.text;
  return (
    <button
      type="button"
      disabled={!enabled}
      onClick={enabled ? onClick : undefined}
      style={{
        flex: 1,
        height: 40,
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'center',
        gap: 6,
        borderRadius: borderRadius.md,
        border: `1px solid ${!enabled ? 'transparent' : destructive ? colors.error : colors.border}`,
        background: bg,
        color: fg,
        fontSize: 14,
        fontWeight: 500,
        cursor: enabled ? 'pointer' : 'not-allowed',
        opacity: enabled ? 1 : 0.7,
      }}
    >
      {icon}
      {label}
    </button>
  );
}

/**
 * 临时阵容管理面板（公共组件）。
 *
 * @param pinned 当前是否固定（图钉激活态；仅在 onPinToggle 非 null 时有意义）
 * @param onPinToggle 图钉切换回调；非 null 时显示图钉按钮（列表页固定模式）
 * @param onClose 关闭回调；非 null 时显示关闭按钮，去编辑跳转前调用（列表页覆盖层）；
 *                null = 模态弹窗模式（详情页），由遮罩负责关闭
 */
export function TempLineupPanel({
  pinned = false,
  onPinToggle,
  onClose,
}: {
  pinned?: boolean;
  onPinToggle?: () => void;
  onClose?: () => void;
}) {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const entries = useTemporaryLineupStore((s) => s.entries);
  const removeAt = useTemporaryLineupStore((s) => s.removeAt);
  const clear = useTemporaryLineupStore((s) => s.clear);

  // 渲染时从图鉴目录重建形态对象（formId → family/form；对齐 Flutter 恢复语义）
  const [catalog, setCatalog] = useState<PetFamily[] | null>(null);
  useEffect(() => {
    loadPetCatalog().then(setCatalog).catch(() => setCatalog(null));
  }, []);
  const formByKey = useMemo(() => {
    const map = new Map<number, { family: PetFamily; form: PetFormEntry }>();
    if (!catalog) return map;
    for (const f of catalog) {
      for (const form of f.forms) {
        map.set(form.formId, { family: f, form });
      }
    }
    return map;
  }, [catalog]);

  const hasMembers = entries.length > 0;

  /** 去编辑：构造交接 → 关闭面板 → 清空草稿 → 跳转新建编辑页（顺序对齐 Flutter 竞态修复） */
  const handleGoEdit = () => {
    if (entries.length === 0) return;
    const stamp = Date.now();
    saveScanHandoff({
      name: '',
      slots: Array.from({ length: 6 }, (_, i) => {
        const e = entries[i];
        if (!e) return { slotId: `slot_${stamp}_${i}`, pet: null };
        // 养成交接口径（2026-09-24 用户拍板）：交接**只落形态**（familyId/name/iconUrl/formId），
        // 性格 / 个体值 / 血脉 / 技能四项均不预置，由用户在编辑面板自行配置
        // （对齐 Android `TeamEditViewModel.fillSlotsFromTempLineup`「仅 petFormId，技能/性格/血脉留待用户配置」）。
        // 历史：5B-1 曾在此按推荐构建预填四项（注释称「对齐 Flutter createDefaultPetBuild」，实为误对齐）。
        return {
          slotId: `slot_${stamp}_${i}`,
          pet: {
            familyId: e.familyId,
            name: e.petName,
            iconUrl: e.iconUrl,
            formId: e.formId,
            nature: null,
            skills: [],
          },
          slotType: 'normal' as const,
          randomType: null,
        };
      }),
      magicId: null,
    });
    onClose?.();
    clear();
    navigate('/teams/new');
  };

  return (
    <>
      <div
        data-testid="temp_lineup_panel"
        style={{
          background: colors.surface,
          borderRadius: borderRadius.xl,
          border: `1px solid ${colors.border}`,
          boxShadow: '0 8px 24px rgba(0,0,0,0.14)', /* @theme-fixed: 浮层投影（固定深度，不随主题） */
          overflow: 'hidden',
          // 入场动画（对齐 Flutter temp_lineup_sheet.dart:52-54 FadeTransition+ScaleTransition
          // 280ms easeOutCubic，自右下角展开）
          animation: 'tempLineupIn 280ms cubic-bezier(0.215, 0.61, 0.355, 1) both',
          transformOrigin: 'bottom right',
        }}
      >
      {/* 标题栏：图标 + 标题 + 计数 + 图钉/关闭 */}
      <div
        style={{
          display: 'flex',
          alignItems: 'center',
          gap: 8,
          padding: '10px 12px',
          borderBottom: `1px solid ${colors.border}`,
        }}
      >
        <BookMarked size={20} color={colors.textSecondary} />
        <span style={{ fontSize: 16, fontWeight: 700, color: colors.text }}>
          {t('pet_list_temp_lineup')}
        </span>
        <span
          style={{
            padding: '2px 8px',
            borderRadius: borderRadius.round,
            background: colors.surfaceSecondary,
            fontSize: 12,
            fontWeight: 500,
            color: colors.textSecondary,
          }}
        >
          {entries.length}/{TEMP_LINEUP_MAX_SIZE}
        </span>
        <div style={{ flex: 1 }} />
        {onPinToggle && (
          <button
            type="button"
            aria-label={pinned ? t('temp_lineup_unpin') : t('temp_lineup_pin')}
            title={pinned ? t('temp_lineup_unpin') : t('temp_lineup_pin')}
            onClick={onPinToggle}
            style={{
              padding: 6,
              border: 'none',
              background: 'transparent',
              cursor: 'pointer',
              display: 'flex',
              color: pinned ? colors.primary : colors.textSecondary,
            }}
          >
            <Pin size={18} fill={pinned ? colors.primary : 'none'} />
          </button>
        )}
        {onClose && (
          <button
            type="button"
            aria-label={t('temp_lineup_close')}
            title={t('temp_lineup_close')}
            onClick={onClose}
            style={{
              padding: 6,
              border: 'none',
              background: 'transparent',
              cursor: 'pointer',
              display: 'flex',
              color: colors.textSecondary,
            }}
          >
            <X size={18} />
          </button>
        )}
      </div>

      {/* 头像行：空阵容提示 / 可删除小头像序列 */}
      <div style={{ padding: '14px 16px' }}>
        {!hasMembers ? (
          <div style={{ height: 36, display: 'flex', alignItems: 'center', justifyContent: 'center', fontSize: 13, color: colors.textTertiary }}>
            {t('temp_lineup_empty_hint')}
          </div>
        ) : (
          <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
            {entries.map((e, i) => {
              const hit = formByKey.get(e.formId);
              return (
                <DeletableAvatar
                  key={`${e.familyId}:${e.formId}`}
                  familyName={hit?.family.name ?? e.familyName}
                  form={hit?.form ?? null}
                  onRemove={() => removeAt(i)}
                />
              );
            })}
          </div>
        )}
      </div>

      {/* 底部操作：清空（直接清空无确认）+ 去编辑（空阵容两按钮禁用） */}
      <div style={{ display: 'flex', gap: 12, padding: `0 16px ${spacing.md}px` }}>
        <ActionButton
          label={t('temp_lineup_clear')}
          icon={<Trash2 size={16} />}
          enabled={hasMembers}
          destructive
          onClick={clear}
        />
        <ActionButton
          label={t('temp_lineup_go_edit')}
          icon={<Pencil size={16} />}
          enabled={hasMembers}
          primary
          onClick={handleGoEdit}
        />
      </div>
      </div>
      {/* 单份 keyframes 注入（入场淡入+右下缩放，280ms easeOutCubic） */}
      <style>{`
        @keyframes tempLineupIn {
          from { opacity: 0; transform: scale(0.85); }
          to { opacity: 1; transform: scale(1); }
        }
      `}</style>
    </>
  );
}

/** 模态包装（详情页场景）：遮罩点击关闭 + 底部居中面板（对齐 showTempLineupSheet） */
export function TempLineupModal({ open, onClose }: { open: boolean; onClose: () => void }) {
  const { t } = useTranslation();
  if (!open) return null;
  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label={t('pet_list_temp_lineup')}
      data-testid="temp_lineup_modal"
      onClick={onClose}
      style={{
        position: 'fixed',
        inset: 0,
        zIndex: 300,
        background: 'rgba(0,0,0,0.54)', /* @theme-fixed: 遮罩/压暗底（固定不透明度） */
        display: 'flex',
        alignItems: 'flex-end',
        justifyContent: 'center',
        padding: '0 16px 24px',
      }}
    >
      <div onClick={(e) => e.stopPropagation()} style={{ width: '100%', maxWidth: 560 }}>
        <TempLineupPanel />
      </div>
    </div>
  );
}
