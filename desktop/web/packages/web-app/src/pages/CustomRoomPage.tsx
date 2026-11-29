/**
 * 自建房间页（M2b · 直达页容器）
 *
 * 2026-09-04 重构：房间交互逻辑抽至 `CustomRoomPanel`（可复用组件），
 * 本页保留 `/custom-room` 路由作为「直达深链」载体：渲染同一面板 + 页面标题。
 * 首页（HomePage）内嵌房间面板后不再跳转本页；两者共享面板 = UI/状态机唯一实现。
 *
 * ✅ 符合 L1-003（UI 仅渲染）、L1-014（房间状态在 customRoomStore 全局容器）、
 *    L2-011（复用 CustomRoomPanel，不复制实现）
 */
import { useNavigate, useSearchParams } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import { colors, spacing, typography } from '@loyshowdown/shared-ui';
import CustomRoomPanel from '../components/customRoom/CustomRoomPanel';

/** 自建房间直达页（/custom-room?teamId= 深链支持） */
export default function CustomRoomPage() {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const [searchParams] = useSearchParams();
  const initialTeamId = searchParams.get('teamId');

  return (
    <div style={{ padding: spacing.xl }}>
      <h1 data-testid="custom_room_title" style={{ ...typography.h2, color: colors.text, marginBottom: spacing.lg }}>
        {t('custom_room_title')}
      </h1>
      {/* 面板：带卡片包装 + 居中限宽；离开回首页 */}
      <CustomRoomPanel
        initialTeamId={initialTeamId}
        wrapCard
        maxWidth={560}
        onExit={() => navigate('/')}
      />
    </div>
  );
}
