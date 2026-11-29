/**
 * 公告弹窗（ADR-079 起步，ADR-424 语义变更：「所有新公告都弹」）
 *
 * 当前语义（2026-11-28 用户拍板；取代 ADR-079「仅『开发进度』标签弹」）：
 * - 启动后拉一次 GET /announcements（公开端，无需登录），**全部公告**均为候选；
 * - 弹「最新一条未读」（未读 = 指纹不在已读集合），一次会话一条；其余未读下次启动依次消化；
 * - 任何关闭动作（按钮 / 点遮罩 / 查看公告跳转）即记已读（指纹入集合）；
 * - 管理端编辑公告正文 → 内容哈希变化 → 指纹变化 → 重弹一次（运营更新即重见，ADR-079 保留）；
 * - 存量迁移：首次拉取时把当时除最新一条外的全部公告记已读（旧单槽键一并入集），
 *   既不轰炸存量，又让「最新公告要弹窗」立时生效。
 *
 * 存储（localStorage）：
 * - `loy_dev_progress_seen_v2`：已读指纹 JSON 数组（容量 SEEN_CAP，超限淘汰最旧）；
 * - `loy_dev_progress_dismissed_v1`：旧单槽已读记录，仅迁移期读取一次（只读不写）。
 *
 * 展示：分类 chip（AnnouncementCategoryChip，与公告列表页同词表）+ 标题 + 正文
 * （条目化公告逐条出行目正文，旧形态整段 content，对齐公告列表页渲染口径）。
 *
 * 挂载：web-app App.tsx + desktop-app App.tsx 各一次（三端中 Web/Windows 共用本组件）。
 * 样式对齐 TraitQuizDialog 弹窗范式（遮罩 + maxWidth 400 + Radius.card，全令牌取值）。
 * ✅ 符合 L1-003（仅渲染）、L1-007/008（令牌取值）、L2-008（单一职责）
 */
import { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useNavigate } from 'react-router-dom';
import { colors, spacing, borderRadius } from '@loyshowdown/shared-ui';
import { announcementsApi, type AnnouncementItem } from '../api/announcements';
import { safeGetItem, safeSetItem } from '../utils/safeStorage';
// 纯逻辑单源（Node 单测可跑，Android 端 DevProgressLogic 同构；语义详见该模块 KDoc）
import {
  displayEntriesOf,
  fingerprintOf,
  migrateSeenFingerprints,
  pickLatestUnseen,
  withSeen,
} from './devProgress';
import { AnnouncementCategoryChip } from './AnnouncementCategoryChip';

/** 已读指纹集合（JSON 数组）的 localStorage 键。 */
const SEEN_STORAGE_KEY = 'loy_dev_progress_seen_v2';
/** 旧单槽已读记录键（ADR-079 时代；迁移期只读一次，此后不再写）。 */
const LEGACY_DISMISSED_KEY = 'loy_dev_progress_dismissed_v1';

/** 会话级标记：一次 JS 会话最多拉一次（StrictMode 双挂载也不重复）。 */
let fetchedThisSession = false;

/** 读已读指纹集合：键不存在 / JSON 损坏 → null（调用方触发存量迁移重建）。 */
function loadSeen(): string[] | null {
  const raw = safeGetItem(SEEN_STORAGE_KEY);
  if (raw == null) return null;
  try {
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed.filter((x) => typeof x === 'string') : null;
  } catch {
    return null;
  }
}

export default function DevProgressPopup() {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const [notice, setNotice] = useState<AnnouncementItem | null>(null);

  useEffect(() => {
    if (fetchedThisSession) return;
    fetchedThisSession = true;
    announcementsApi
      .list()
      .then((list) => {
        if (list.length === 0) return;
        // 首次拉取（无 v2 键或存储损坏）→ 存量迁移：除最新一条外全部记已读
        let seen = loadSeen();
        if (seen == null) {
          seen = migrateSeenFingerprints(list, safeGetItem(LEGACY_DISMISSED_KEY));
          safeSetItem(SEEN_STORAGE_KEY, JSON.stringify(seen));
        }
        const latest = pickLatestUnseen(list, new Set(seen));
        if (!latest) return;
        setNotice(latest);
      })
      .catch(() => {
        // 公告拉取失败静默（弹窗是锦上添花，不阻塞启动主流程）
      });
  }, []);

  if (!notice) return null;

  const dismiss = () => {
    const seen = loadSeen() ?? [];
    safeSetItem(SEEN_STORAGE_KEY, JSON.stringify(withSeen(seen, fingerprintOf(notice))));
    setNotice(null);
  };

  const entries = displayEntriesOf(notice);

  return (
    <div
      data-testid="dev_progress_popup"
      style={{
        position: 'fixed',
        inset: 0,
        background: 'rgba(0,0,0,0.4)', /* @theme-fixed: 遮罩/压暗底（固定不透明度） */
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'center',
        zIndex: 220,
        padding: spacing.lg,
      }}
      onClick={dismiss}
    >
      <div
        style={{
          width: '100%',
          maxWidth: 400,
          background: colors.surface,
          borderRadius: borderRadius.card,
          padding: spacing.lg,
          maxHeight: '86vh',
          overflowY: 'auto',
        }}
        // 卡片内点击不透传到遮罩（对齐 TraitQuizDialog 遮罩仅点击背景关闭的语义）
        onClick={(e) => e.stopPropagation()}
      >
        {/* 分类 chip + 标题 */}
        <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
          <AnnouncementCategoryChip category={notice.category} />
          <div style={{ fontSize: 16, fontWeight: 700, color: colors.text, minWidth: 0 }}>
            {notice.title || t('dev_progress_fallback_title')}
          </div>
        </div>

        {/* 正文：条目化公告逐条渲染，旧形态整段（保留换行） */}
        {entries.map((entry, i) => (
          <div
            key={i}
            style={{
              fontSize: 13,
              color: colors.text,
              lineHeight: 1.7,
              marginTop: i === 0 ? spacing.md : spacing.sm,
              whiteSpace: 'pre-wrap',
              wordBreak: 'break-word',
            }}
          >
            {entry}
          </div>
        ))}

        {/* 底部：查看全部公告（跳转即视为已读）+ 我知道了 */}
        <div style={{ display: 'flex', alignItems: 'center', gap: 14, marginTop: spacing.lg }}>
          <button
            onClick={() => {
              dismiss();
              navigate('/announcements');
            }}
            style={{
              border: 'none',
              background: 'transparent',
              color: colors.textSecondary,
              fontSize: 13,
              cursor: 'pointer',
              padding: '8px 4px',
            }}
          >
            {t('dev_progress_view_all')}
          </button>
          <button
            data-testid="dev_progress_dismiss"
            onClick={dismiss}
            style={{
              flex: 1,
              background: colors.primary,
              color: '#FFFFFF',
              border: 'none',
              borderRadius: borderRadius.ctrl,
              padding: 12,
              fontSize: 15,
              fontWeight: 700,
              cursor: 'pointer',
            }}
          >
            {t('dev_progress_dismiss')}
          </button>
        </div>
      </div>
    </div>
  );
}
