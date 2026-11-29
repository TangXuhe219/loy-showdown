/**
 * 「传动」术语动作按钮（2026-09-14 新增）
 *
 * 需求：技能描述里的「传动」既要像其他名词一样弹出解释，还要在弹窗里多一个按钮
 * 直接跳到「传动模拟」页（用户第一轮原话）。
 *
 * 判定依据（硬编码特例，用户第二轮拍板「只给『传动』硬编码按钮」）：
 *   术语条目的 officialDescId === 1033（对应 term_glossaries.json 的 uid=desc_1033 / term=传动）。
 *   其余术语一律返回 null（不渲染任何按钮），保持术语弹窗原有极简观感。
 *
 * 跳转语义（用户第二轮 / 第三轮拍板）：
 * - 从「精灵的技能列表 / 详情」进入 → 带形态（?form=，形态级粒度），不带技能；
 * - 从「技能详情」进入 → 不带上下文（不传 formId，传动模拟页按「未选精灵」全技能表起步）；
 * - 无论来源，一律透传 ?from=<当前页面路径>，供传动模拟页右下角「返回{页面名}」按钮回跳。
 *
 * 本组件位于 web-app 层（可用 react-router / i18next），再以 renderTermAction 注入给
 * shared-ui 的 TermRichText（本包无路由/i18n 依赖，故由调用方注入）。
 * ✅ 符合 L1-003（跳转收口于此，页面仅接线）、L1-007/008（样式取 tokens）
 */
import { useLocation, useNavigate } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import { ArrowRight } from 'lucide-react';
import { colors, type TermGlossaryEntry } from '@loyshowdown/shared-ui';

/** 「传动」术语的官方描述 id（唯一数据依据；勿改，改需同步 term_glossaries.json） */
export const TRANSMISSION_TERM_DESC_ID = 1033;

/** 传动模拟页深链：?from=<来源页路径>（必带）+ ?form=<形态 id>（形态级，可省） */
export function buildTransmissionUrl(from: string, formId?: number | null): string {
  const params = new URLSearchParams();
  params.set('from', from);
  if (formId != null) params.set('form', String(formId));
  return `/transmission?${params.toString()}`;
}

export interface TermTransmissionActionProps {
  /** 当前弹窗中的术语条目（非「传动」返回 null） */
  entry: TermGlossaryEntry;
  /** 形态 id（形态级粒度；来自精灵技能列表时传入，来自技能详情时不传） */
  formId?: number | null;
  /**
   * 跳转前钩子：编辑页用它落草稿（如阵容编辑 saveTeamDraft），
   * 保证跳走再返回时不丢已编辑内容（用户第四/五轮拍板）。
   */
  onBeforeNavigate?: () => void;
}

/** 术语弹窗标题行右侧的「跳传动模拟」图标按钮；非「传动」术语不渲染 */
export function TermTransmissionAction({ entry, formId, onBeforeNavigate }: TermTransmissionActionProps): React.ReactElement | null {
  const navigate = useNavigate();
  const location = useLocation();
  const { t } = useTranslation();
  if (entry.officialDescId !== TRANSMISSION_TERM_DESC_ID) return null;
  const label = t('transmission_jump');
  return (
    <button
      type="button"
      data-testid="term_transmission_jump"
      aria-label={label}
      title={label}
      onClick={(e) => {
        e.stopPropagation();
        onBeforeNavigate?.();
        // 来源页带 query 一起透传（如精灵详情页 /pets/1?form=2&tab=skills），
        // 保证传动模拟页「返回{页面名}」能原样还原来源页状态
        navigate(buildTransmissionUrl(location.pathname + location.search, formId));
      }}
      style={{
        flexShrink: 0,
        width: 28,
        height: 28,
        display: 'inline-flex',
        alignItems: 'center',
        justifyContent: 'center',
        borderRadius: '50%',
        border: `1px solid ${colors.border}`,
        background: colors.surface,
        color: colors.primary,
        cursor: 'pointer',
        padding: 0,
      }}
    >
      <ArrowRight size={15} />
    </button>
  );
}
