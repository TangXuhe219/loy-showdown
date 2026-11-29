/**
 * 血脉徽章（会话BA · 对齐 Flutter bloodline_badge.dart）
 *
 * 精灵信息卡处标识血脉类型：
 * - 系别血脉（'type'）：血脉属性图标 + 「血脉」标签（紫）
 * - 首领血脉（'leader'，及其他值兜底）：皇冠图标 + 「首领」标签（琥珀）
 *
 * 调用方负责判断是否渲染：敌方无血脉数据（防泄露）不构造本组件（对齐参考端口径）。
 * 会话BF（P3）：标签「血脉/首领」迁 i18n（battle_bloodline_badge / battle_bloodline_leader_badge，
 * title 与文案同键）。
 */
import { useTranslation } from 'react-i18next';
import { Crown } from 'lucide-react';
import { TypeIcon, borderRadius } from '@loyshowdown/shared-ui';

export function BloodlineBadge({
  bloodlineType,
  bloodlineElement,
}: {
  bloodlineType: string;
  bloodlineElement?: string | null;
}) {
  const { t } = useTranslation();
  if (bloodlineType === 'type') {
    return (
      <span
        title={t('battle_bloodline_badge')}
        style={{
          display: 'inline-flex',
          alignItems: 'center',
          gap: 2,
          padding: '1px 4px',
          borderRadius: borderRadius.r6,
          background: 'rgba(156, 39, 176, 0.1)',
          border: '1px solid rgba(156, 39, 176, 0.4)',
          fontSize: 10,
          fontWeight: 600,
          color: '#9c27b0',
        }}
      >
        {bloodlineElement && <TypeIcon type={bloodlineElement} size={14} />}
        {t('battle_bloodline_badge')}
      </span>
    );
  }
  // 首领血脉（含未知值兜底，对齐参考端 else 分支）
  return (
    <span
      title={t('battle_bloodline_leader_badge')}
      style={{
        display: 'inline-flex',
        alignItems: 'center',
        gap: 2,
        padding: '1px 4px',
        borderRadius: borderRadius.r6,
        background: 'rgba(255, 193, 7, 0.15)',
        border: '1px solid rgba(255, 193, 7, 0.5)',
        fontSize: 10,
        fontWeight: 600,
        color: '#ffc107',
      }}
    >
      <Crown size={12} />
      {t('battle_bloodline_leader_badge')}
    </span>
  );
}
