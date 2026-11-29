/**
 * 回到顶部浮动按钮（对齐 Flutter 回到顶部 FAB：滚动超过一屏才显示，点击平滑回顶）。
 * 参考端先例（滚动 offset > 一屏高度 → FloatingActionButton.small + Icons.arrow_upward）：
 * - plaza_lineup_list_page.dart:86-102
 * - team_list_page.dart:132-148 同款
 *
 * 实现说明（2026-09-14：收敛为「文档级 scroll 捕获」单点全局方案）：
 * web-app / 桌面壳层的主滚动容器是外壳 `<main overflow:auto>`（非 window）；此外约 20 个页面
 * 自带内层 `overflow` 滚动容器（根 `height:100%` + 内层 `flex:1 overflow auto`，此时 `<main>`
 * 不滚动）。若仅在外壳挂载并「向上找最近可滚动祖先」，则无法覆盖这些内层滚动页（其滚动容器
 * 是挂载点的子孙而非祖先）。
 *
 * 故改用文档级捕获监听（`scroll` 不冒泡，但捕获阶段可由 document 收到任意后代滚动容器的
 * scroll）：单一实例即自动覆盖全部「内容超过一屏」的滚动容器——外壳 `<main>` 与各页内层
 * 容器一视同仁，无需逐页挂载，且对后续新增页面零维护。阈值统一为「滚动超过一屏高度」
 * （`scrollTop > window.innerHeight`，与既有 Web 实现及 Flutter 语义一致）。
 *
 * 避让说明（2026-09-14：右下角浮层垂直堆叠上移让位）：
 * 本浮球是 `position: fixed`，其 `bottom` 相对「视口」而非外壳 `<main>`（`<main>` 是 flex:1，
 * 会被移动端 BottomNav 顶起 84px，但固定定位不随之变化）。因此移动端（<840px）本浮球会与
 * 占视口底部 84px 的 BottomNav 重合；精灵图鉴 / 精灵详情 / 文章区的页面级 FAB 也与本浮球
 * 同锚右下角而被压住。
 * 统一契约：凡「占据右下角浮层」的元素（底部导航栏、页面级 FAB）一律标注
 * `data-floating-anchor`，本浮球在显示时探测这些锚点中与自身水平投影重叠者的最高上沿，
 * 把自身堆叠到其上方（间距取 spacing.md）。未标注的元素不参与避让。
 * 配套：页面级 FAB 自身引用外壳 CSS 变量 `--loy-bottom-inset`（移动端 84px / 桌面端 0px）
 * 抬到 BottomNav 之上（见 App.tsx AppLayout），故本浮球只需再叠到它们之上即可，两者不冲突。
 */
import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { useLocation } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import { ArrowUp } from 'lucide-react';
import { colors, shadows, spacing } from '@loyshowdown/shared-ui';
import { useUiPreferencesStore } from '../stores/uiPreferencesStore';

/** 无锚点时的基准底距（桌面端常态） */
const BASE_BOTTOM = 28;
/** 浮球尺寸（对齐参考端 FloatingActionButton.small 40dp）与右距 */
const FAB_SIZE = 40;
const FAB_RIGHT = 20;
/** 与避让锚点之间的垂直间距 */
const AVOID_GAP = spacing.md;

export function BackToTopFab() {
  const { t } = useTranslation();
  const location = useLocation();
  const [visible, setVisible] = useState(false);
  const [bottom, setBottom] = useState(BASE_BOTTOM);
  const scrollerRef = useRef<HTMLElement | null>(null);
  // ADR-051：底栏收起 / 回位时须重测避让（底栏是 `data-floating-anchor` 锚点之一，
  // 收起后高度为 0 且摘除标记，本浮球须相应回落，否则会为一条不在位的底栏空让位）
  const bottomNavHidden = useUiPreferencesStore((s) => s.bottomNavHidden);

  useEffect(() => {
    const onScroll = (e: Event) => {
      const el = e.target;
      if (!(el instanceof HTMLElement)) return;
      const oy = window.getComputedStyle(el).overflowY;
      if (oy !== 'auto' && oy !== 'scroll') return;
      if (el.scrollHeight <= el.clientHeight + 1) return; // 内容不足一屏，不可滚动
      scrollerRef.current = el;
      setVisible(el.scrollTop > window.innerHeight); // 阈值：滚动超过一屏高度
    };
    document.addEventListener('scroll', onScroll, { capture: true, passive: true });
    return () => document.removeEventListener('scroll', onScroll, { capture: true });
  }, []);

  // 路由切换：新页面滚动容器通常在顶部，重置可见态，避免上一页浮球残留
  useEffect(() => {
    setVisible(false);
    scrollerRef.current = null;
  }, [location.pathname]);

  // 右下角避让：仅在与锚点水平投影重叠时才上移，否则回落基准底距
  useLayoutEffect(() => {
    if (!visible) return;
    const measure = () => {
      const left = window.innerWidth - FAB_RIGHT - FAB_SIZE;
      const right = window.innerWidth - FAB_RIGHT;
      let next = BASE_BOTTOM;
      document.querySelectorAll('[data-floating-anchor]').forEach((node) => {
        const rect = node.getBoundingClientRect();
        if (rect.width === 0 || rect.height === 0) return; // 未渲染 / 已隐藏，不参与避让
        if (rect.right <= left || rect.left >= right) return; // 水平不重叠
        next = Math.max(next, window.innerHeight - rect.top + AVOID_GAP);
      });
      setBottom(next);
    };
    measure();
    window.addEventListener('resize', measure);
    return () => window.removeEventListener('resize', measure);
  }, [visible, location.pathname, bottomNavHidden]);

  const scrollToTop = () => {
    scrollerRef.current?.scrollTo({ top: 0, behavior: 'smooth' });
  };

  return (
    <div style={{ position: 'fixed', right: FAB_RIGHT, bottom, zIndex: 60 }}>
      {visible && (
        <button
          data-testid="back_to_top_fab"
          aria-label={t('back_to_top')}
          onClick={scrollToTop}
          style={{
            width: FAB_SIZE,
            height: FAB_SIZE,
            borderRadius: '50%',
            border: 'none',
            background: colors.surface,
            color: colors.text,
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
            cursor: 'pointer',
            boxShadow: shadows.md,
          }}
        >
          <ArrowUp size={18} />
        </button>
      )}
    </div>
  );
}
