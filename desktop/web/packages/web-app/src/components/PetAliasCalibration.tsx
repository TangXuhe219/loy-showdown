/**
 * 搜索未命中「校准块」（ADR-129 · D4 建议 / D5 指认）——**跨搜索面共享组件**。
 *
 * 用途：凡「能搜精灵」的主要搜索面，零命中时都应给出同一套校准入口：
 * ① **建议 chips**：`suggestNames` 本地近似名称（离线可用；无建议不渲染该行），点击把搜索词
 *    换成该名字（由调用方 `onPickSuggestion` 决定落地方式）；
 * ② **指认 CTA**：打开共享精灵选择器（`PetSelectionDialog`，家族级）→ 选中即提交
 *    `submitPetAlias`（D1：需登录）。成功后 store 本地即时并库 → 调用方订阅重算 → 本次搜索立刻命中；
 * ③ 错误码**逐项如实提示**（login_required / rate_limited / target_unknown / moderation_blocked /
 *    alias_too_long / empty / network，其余归 generic 兜底），禁止把内容安全或靶缺失混报为网络错误。
 *
 * 覆盖范围（用户 2026-10-17 口径「扩展到所有能搜索精灵的主要窗口」）：
 * 图鉴列表页（PetListPage）/ 工具页全局搜索（ToolsHubPage，Showdown 搜索框经 `/tools?q=` 同源）/
 * 精灵选择器等；`data-testid` 沿用 `alias_suggest_row` / `alias_suggest_chip` / `alias_claim_cta`
 * （历史测试与对表口径不变）。
 *
 * ✅ 符合 L2-011（跨页复用，禁止复制粘贴）、L1-016（校准入口单点收敛）
 */
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { colors, spacing, tint, typography, useToast, borderRadius } from '@loyshowdown/shared-ui';
import { submitPetAlias } from '../data/petAliasStore';
import type { PetFamily } from '../data/petCatalog';
import { PetSelectionDialog } from './petSelection/PetSelectionDialog';

export interface PetAliasCalibrationProps {
  /** 当前搜索词（空串 / 纯空白 → 不渲染指认 CTA，也不发请求） */
  query: string;
  /** 「你是不是要找」候选（由调用方用 `suggestNames` 计算；空数组 → 整行不渲染） */
  suggestions: readonly string[];
  /** 指认选择器候选（通常为全量图鉴家族） */
  families: PetFamily[];
  /** 点击建议 chip：调用方决定如何改写搜索词 */
  onPickSuggestion: (name: string) => void;
  /** 顶部间距（不同搜索面留白不同；缺省 spacing.md） */
  marginTop?: number;
}

/** 搜索未命中校准块（建议 chips + 指认 CTA + 家族级选择器） */
export function PetAliasCalibration({
  query,
  suggestions,
  families,
  onPickSuggestion,
  marginTop = spacing.md,
}: PetAliasCalibrationProps) {
  const { t } = useTranslation();
  const { toast } = useToast();
  const [pickerOpen, setPickerOpen] = useState(false);
  const [claiming, setClaiming] = useState(false);

  /** 选中家族 = 指认靶（共享选择器为家族级 → 形态取主形态，对齐 ADR-129 §4.2「不猜具体形态」） */
  const submitClaim = async (family: PetFamily) => {
    const alias = query.trim();
    const petName = family.mainForm.petName;
    setPickerOpen(false);
    setClaiming(true);
    try {
      const result = await submitPetAlias({
        alias,
        petName,
        formName: family.mainForm.formName || undefined,
      });
      if (result.ok) {
        toast(
          result.promoted
            ? t('pet_list_alias_ok_promoted')
            : t('pet_list_alias_ok_pending', { alias, petName: result.petName ?? petName }),
          'success',
        );
        return;
      }
      switch (result.error) {
        case 'login_required':
          toast(t('pet_list_alias_login_required'), 'warning');
          break;
        case 'rate_limited':
          toast(t('pet_list_alias_rate_limited'), 'warning');
          break;
        case 'target_unknown':
          toast(t('pet_list_alias_err_target_unknown'), 'error');
          break;
        case 'moderation_blocked':
          toast(t('pet_list_alias_err_moderation_blocked'), 'error');
          break;
        case 'alias_too_long':
          toast(t('pet_list_alias_err_alias_too_long'), 'error');
          break;
        case 'empty':
          toast(t('pet_list_alias_err_empty'), 'error');
          break;
        case 'network':
          toast(t('pet_list_alias_err_network'), 'error');
          break;
        default:
          toast(t('pet_list_alias_err_generic'), 'error');
      }
    } finally {
      setClaiming(false);
    }
  };

  return (
    <div
      data-testid="alias_calibration"
      style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', marginTop }}
    >
      {/* D4「你是不是要找」：本地建议 chip（点击即改搜索词；无建议整行不渲染） */}
      {suggestions.length > 0 && (
        <div
          data-testid="alias_suggest_row"
          style={{
            display: 'flex',
            flexWrap: 'wrap',
            gap: spacing.sm,
            justifyContent: 'center',
            alignItems: 'center',
            marginTop: spacing.sm,
          }}
        >
          <span style={{ ...typography.bodySmall, color: colors.textSecondary }}>
            {t('pet_list_alias_suggest_label')}
          </span>
          {suggestions.map((name) => (
            <button
              key={name}
              type="button"
              data-testid="alias_suggest_chip"
              onClick={() => onPickSuggestion(name)}
              style={{
                padding: '3px 10px',
                borderRadius: borderRadius.round,
                fontSize: 12,
                fontWeight: 600,
                cursor: 'pointer',
                background: tint(colors.primary, 10),
                color: colors.primary,
                border: `1px solid ${tint(colors.primary, 35)}`,
              }}
            >
              {name}
            </button>
          ))}
        </div>
      )}
      {/* D5 指认 CTA：复用共享精灵选择器（需登录；成功后全站/个人口径即时生效）。
          仅在有搜索词时渲染（空查询 + 筛选所致的空列表不属「搜索未命中」，无指认语义） */}
      {query.trim().length > 0 && (
        <button
          type="button"
          data-testid="alias_claim_cta"
          disabled={claiming}
          onClick={() => setPickerOpen(true)}
          style={{
            marginTop: spacing.md,
            padding: '8px 16px',
            borderRadius: borderRadius.round,
            fontSize: 13,
            fontWeight: 600,
            cursor: claiming ? 'default' : 'pointer',
            background: colors.surface,
            color: colors.primary,
            border: `1.5px solid ${colors.primary}`,
            opacity: claiming ? 0.6 : 1,
          }}
        >
          {t('pet_list_alias_claim_cta', { query: query.trim() })}
        </button>
      )}
      {/* 指认选择器：家族级（titleKey 等 i18n key 与共享组件契约一致）。
          指认 = 用户指认实拍精灵（ADR-129 D5），必须能看到低阶/任意形态 →
          显式关闭「默认最高阶」（2026-11-07 ADR-301） */}
      <PetSelectionDialog
        open={pickerOpen}
        families={families}
        onPick={submitClaim}
        onClose={() => setPickerOpen(false)}
        defaultFeature="any"
        titleKey="pet_list_alias_claim_pick_title"
        searchPlaceholderKey="pet_picker_search_placeholder"
        emptyKey="pet_build_edit_picker_empty"
        countKey="pet_build_edit_picker_count"
        clearTypesKey="pet_build_edit_picker_clear_types"
        testId="alias_claim_pet_picker"
      />
    </div>
  );
}
