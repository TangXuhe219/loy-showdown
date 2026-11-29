/**
 * 战斗助手 · 截图识别页（对齐 Flutter BattleAssistantScanPage 占位）
 * Flutter 该页为「开发中占位」：提示截图识别功能开发中（正式上线后，你可以拍摄或上传游戏截图，OCR + 精灵库匹配识别双方阵容）。截图识别依赖原生通道（相册/相机 + OCR），
 * 浏览器沙箱不支持，web 端同样以占位页呈现（对齐 Flutter 文案一致）：
 * ✅ 符合 L1-003（UI 仅渲染，无原生桥接）
 */
import { Camera, Image } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { colors, spacing, typography, HarmonyCard, borderRadius } from '@loyshowdown/shared-ui';

/** 战斗助手 · 截图识别占位 */
export default function BattleAssistantScanPage() {
  const { t } = useTranslation();
  return (
    <div style={{ padding: spacing.xl }}>
      <h1 data-testid="scan_title" style={{ ...typography.h2, color: colors.text, marginBottom: spacing.lg }}>
        {t('battle_scan_title')}
      </h1>

      <HarmonyCard style={{ padding: spacing.xxl }}>
        <div data-testid="scan_body" style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', gap: spacing.lg, textAlign: 'center' }}>
          {/* 相机图标（对齐 Flutter Icons.photo_camera_outlined） */}
          <span data-testid="scan_icon" style={{ display: 'flex', opacity: 0.6 }}><Camera size={80} /></span>

          <div data-testid="scan_heading" style={{ ...typography.h3, color: colors.text }}>
            {t('battle_scan_heading')}
          </div>

          <div data-testid="scan_desc" style={{ ...typography.body, color: colors.textSecondary, maxWidth: 420 }}>
            {t('battle_scan_desc')}          </div>

          {/* 占位操作按钮（开发中不响应，对齐 Flutter disabled 按钮） */}
          <div style={{ display: 'flex', gap: spacing.md, flexWrap: 'wrap', justifyContent: 'center' }}>
            <button
              data-testid="scan_pick_photo"
              disabled
              style={{
                padding: '12px 24px',
                borderRadius: borderRadius.round,
                border: 'none',
                background: colors.surfaceSecondaryStrong,
                color: colors.textTertiary,
                fontSize: 14,
                cursor: 'not-allowed',
              }}
            >
              <Image size={14} style={{ marginRight: 6, verticalAlign: 'middle' }} />{t('battle_scan_pick_photo')}
            </button>
            <button
              data-testid="scan_take_photo"
              disabled
              style={{
                padding: '12px 24px',
                borderRadius: borderRadius.round,
                border: 'none',
                background: colors.surfaceSecondaryStrong,
                color: colors.textTertiary,
                fontSize: 14,
                cursor: 'not-allowed',
              }}
            >
              <Camera size={14} style={{ marginRight: 6, verticalAlign: 'middle' }} />{t('battle_scan_take_photo')}
            </button>
          </div>
        </div>
      </HarmonyCard>
    </div>
  );
}
