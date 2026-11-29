/**
 * BK③（2026-09-10）：404 通配兜底页（App.tsx 路由表尾 <Route path="*">）。
 * 此前未知 URL 渲染空白内容区（壳层导航仍在，ErrorBoundary 不兜未匹配路由）；
 * 本页以轻量空态收口：404 文案 + 返回首页，复用 shared-ui EmptyState。
 */
import { useNavigate } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import { EmptyState } from '@loyshowdown/shared-ui';

export default function NotFoundPage() {
  const { t } = useTranslation();
  const navigate = useNavigate();
  return (
    <div data-testid="not_found_page" style={{ padding: '48px 16px', display: 'flex', justifyContent: 'center' }}>
      <EmptyState
        icon="🧭"
        title={t('not_found_title')}
        subtitle={t('not_found_subtitle')}
        actionLabel={t('not_found_back_home')}
        onAction={() => navigate('/')}
      />
    </div>
  );
}
