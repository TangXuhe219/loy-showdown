/**
 * 启动页覆盖层（对齐 Flutter splash_page.dart + main.dart 每日首启逻辑）
 *
 * 参考端行为（splash_page.dart:41-133 / main.dart:467,505）：
 * - 每日首次启动展示 1.5 秒（无跳过按钮，强制展示完整时长）
 * - 全屏背景与主界面一致（避免切换闪烁），居中 logo + 应用名 + slogan
 * - 日期标志持久化；存储异常时降级（不阻断主流程，仅每次启动都展示）
 *
 * Web 形态：挂载于 App 顶层 fixed 覆盖层；logo 用主色圆点（web 无 app_logo 资产，
 * 分派口径）；1.5s 后 300ms 淡出再卸载。文案消费 locales 既有孤儿键
 * splash_app_name / splash_title / splash_slogan（zh-CN.json:1054-1056）。
 *
 * **ADR-425 D3（2026-11-28 用户拍板：十几秒不可忍受）**：遮罩全程 `pointerEvents:'none'`——
 * 视觉保留 1.5s，但**不再吃点击**。旧实现 `pointerEvents:'auto'`，这 1.8 秒内任何点击
 * （含底部 4 个 Tab）都落在遮罩上，正是用户反馈「刚打开点什么都没有反应」的字面原因；
 * ADR-215 §5 曾把这条列为「待用户拍板」挂起，本次收口。
 * 顺带覆盖存储不可用场景（`safeGetItem` 恒 null ⇒ 每次打开都展示）：不再阻塞操作。
 */
import { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { colors } from '@loyshowdown/shared-ui';
import { safeGetItem, safeSetItem } from '../utils/safeStorage';

/** 每日一次的日期标志键（记录当日日期，跨日重新展示） */
const SPLASH_SHOWN_DATE_KEY = 'splash_shown_date';
/** 展示时长（对齐参考端 1.5s） */
const SPLASH_DURATION_MS = 1500;
/** 淡出过渡时长 */
const SPLASH_FADE_MS = 300;

/** 本地时区当日日期（toISOString 是 UTC，跨日边界会漂移，故手拼） */
function todayLocalDate(): string {
  const d = new Date();
  const mm = String(d.getMonth() + 1).padStart(2, '0');
  const dd = String(d.getDate()).padStart(2, '0');
  return `${d.getFullYear()}-${mm}-${dd}`;
}

/** 每日首启启动页覆盖层 */
export default function SplashOverlay() {
  const { t } = useTranslation();
  const [visible, setVisible] = useState(() => safeGetItem(SPLASH_SHOWN_DATE_KEY) !== todayLocalDate());
  const [fading, setFading] = useState(false);

  useEffect(() => {
    if (!visible) return;
    // 展示即写当日标志（对齐参考端 SplashNotifier：展示完成后落日期标志）
    safeSetItem(SPLASH_SHOWN_DATE_KEY, todayLocalDate());
    const hideTimer = window.setTimeout(() => setFading(true), SPLASH_DURATION_MS);
    const unmountTimer = window.setTimeout(() => setVisible(false), SPLASH_DURATION_MS + SPLASH_FADE_MS);
    return () => {
      window.clearTimeout(hideTimer);
      window.clearTimeout(unmountTimer);
    };
  }, [visible]);

  if (!visible) return null;
  return (
    <div
      aria-label={t('splash_app_name')}
      style={{
        position: 'fixed',
        inset: 0,
        zIndex: 1000,
        display: 'flex',
        flexDirection: 'column',
        alignItems: 'center',
        justifyContent: 'center',
        background: colors.surface,
        opacity: fading ? 0 : 1,
        transition: `opacity ${SPLASH_FADE_MS}ms ease`,
        // ADR-425 D3：视觉保留、点击穿透（旧值 fading ? 'none' : 'auto' 会吞掉前 1.8s 的所有点击）
        pointerEvents: 'none',
      }}
    >
      {/* 主色圆点 logo（web 无 app_logo 资产，对齐分派口径） */}
      <div
        aria-hidden
        style={{
          width: 96,
          height: 96,
          borderRadius: '50%',
          background: colors.primary,
          boxShadow: '0 8px 24px rgba(0,0,0,0.12)', /* @theme-fixed: 浮层投影（固定深度，不随主题） */
        }}
      />
      {/* 应用名（对齐参考端 Title_M 24 Bold 主文本色，文案 = "Loy Showdown · 洛奕对战平台" 全名键） */}
      <div style={{ marginTop: 24, fontSize: 24, fontWeight: 700, color: colors.text, textAlign: 'center' }}>
        {t('splash_title')}
      </div>
      {/* slogan（对齐参考端 Body_M 14 Regular 三级文本色） */}
      <div style={{ marginTop: 8, fontSize: 14, color: colors.textTertiary, textAlign: 'center' }}>{t('splash_slogan')}</div>
    </div>
  );
}
