/**
 * PlazaLineupPickerDialog 广场阵容选择弹窗（战斗助手敌方阵容「从广场导入」）。
 *
 * C 类新架构原创功能（Flutter 参考端无此入口，需求契约 = 用户 2026-09-21 拍板）：
 * 敌方 6 槽不再只能逐槽手点，可直接搜索广场分享阵容一键填入。
 * 数据源 = GET /social/lineups（匿名可访问，socialApi.listLineups）；
 * 列表自带 team_snapshot_json，选中即解析 members 回调，无需二次请求详情。
 *
 * 成员反查（页面侧）按 (pet_name, form_name) form 级匹配（CORR-RECOG-003 口径：
 * 同名不同形态互为负样本，禁止按名字折叠）；form_name 缺省 = 发布侧默认形态省略键
 * 契约（teamSync.buildTeamSnapshotJson），回退家族主形态即精确语义。
 *
 * ✅ 符合 L1-003（UI 仅渲染）、L1-005（数据经 API 收口）、L1-006（数据驱动列表）
 */
import { useCallback, useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { colors, spacing, typography, Modal, borderRadius } from '@loyshowdown/shared-ui';
import { socialApi, petNamesFromSnapshot, type PlazaLineup } from '../../api/social';

/** 广场快照成员（反查图鉴所需最小字段；form_name 仅非默认形态携带） */
export interface PlazaSnapshotMember {
  pet_name: string;
  form_name?: string;
}

/** 从快照 JSON 提取可导入成员（无 pet_name 的随机位由发布侧保证不写入，仍防御过滤） */
export function parseSnapshotMembers(snapshotJson: string | null | undefined): PlazaSnapshotMember[] {
  if (!snapshotJson) return [];
  try {
    const parsed = JSON.parse(snapshotJson) as { members?: Array<Record<string, unknown>> };
    if (!Array.isArray(parsed?.members)) return [];
    return parsed.members
      .map((m) => ({
        pet_name: typeof m?.pet_name === 'string' ? m.pet_name : '',
        form_name: typeof m?.form_name === 'string' ? m.form_name : undefined,
      }))
      .filter((m) => Boolean(m.pet_name));
  } catch {
    return [];
  }
}

/** 单页条数（与广场列表页同量级；返回满页则视为可能有下一页） */
const PAGE_SIZE = 20;
/** 搜索输入防抖（毫秒） */
const SEARCH_DEBOUNCE_MS = 300;

interface Props {
  open: boolean;
  onClose: () => void;
  /** 选中某阵容：回调其成员列表与标题（页面负责反查图鉴并填槽） */
  onPick: (members: PlazaSnapshotMember[], title: string) => void;
}

/** 广场阵容选择弹窗（搜索 + 最新/热门排序 + 分页加载） */
export function PlazaLineupPickerDialog({ open, onClose, onPick }: Props) {
  const { t } = useTranslation();
  const [keyword, setKeyword] = useState('');
  const [sortBy, setSortBy] = useState<'latest' | 'popular'>('latest');
  const [items, setItems] = useState<PlazaLineup[]>([]);
  const [loading, setLoading] = useState(false);
  const [failed, setFailed] = useState(false);
  /** 已请求过的页数（items 数量可能少于请求数，用请求数判断续页） */
  const pageRef = useRef(0);
  const debounceRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const fetchPage = useCallback(
    async (page: number, replace: boolean) => {
      setLoading(true);
      setFailed(false);
      try {
        const list = await socialApi.listLineups({
          sortBy,
          keyword: keyword.trim() || null,
          page,
          pageSize: PAGE_SIZE,
        });
        pageRef.current = page;
        setItems((prev) => (replace ? list : [...prev, ...list]));
      } catch {
        setFailed(true);
      } finally {
        setLoading(false);
      }
    },
    [keyword, sortBy],
  );

  // 打开 / 关键词（防抖）/ 排序变化 → 重置回第 1 页
  useEffect(() => {
    if (!open) return;
    if (debounceRef.current) clearTimeout(debounceRef.current);
    const delay = items.length > 0 && pageRef.current === 0 ? SEARCH_DEBOUNCE_MS : 0;
    debounceRef.current = setTimeout(() => fetchPage(1, true), delay);
    return () => {
      if (debounceRef.current) clearTimeout(debounceRef.current);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, keyword, sortBy, fetchPage]);

  const hasMore = items.length > 0 && pageRef.current * PAGE_SIZE <= items.length;

  const handleClose = () => {
    setKeyword('');
    setSortBy('latest');
    setItems([]);
    pageRef.current = 0;
    onClose();
  };

  const chipStyle = (active: boolean): React.CSSProperties => ({
    padding: '6px 14px',
    borderRadius: borderRadius.md,
    border: `1px solid ${active ? colors.primary : colors.borderStrong}`,
    background: active ? colors.primarySoft : colors.surface,
    color: active ? colors.primary : colors.textSecondary,
    cursor: 'pointer',
    fontSize: 13,
    fontWeight: active ? 600 : 400,
  });

  return (
    <Modal open={open} onClose={handleClose} title={t('battle_assistant_plaza_import')} maxWidth={640}>
      <div style={{ ...typography.bodySmall, color: colors.textSecondary, marginBottom: spacing.sm }}>
        {t('battle_assistant_plaza_import_hint')}
      </div>

      <div style={{ display: 'flex', gap: spacing.sm, marginBottom: spacing.md }}>
        <input
          data-testid="plaza_search"
          value={keyword}
          onChange={(e) => setKeyword(e.target.value)}
          placeholder={t('battle_assistant_plaza_search_placeholder')}
          style={{
            flex: 1,
            padding: '10px 12px',
            borderRadius: borderRadius.md,
            border: `1px solid ${colors.border}`,
            background: colors.surface,
            color: colors.text,
            fontSize: 13,
          }}
        />
        <button data-testid="plaza_sort_latest" onClick={() => setSortBy('latest')} style={chipStyle(sortBy === 'latest')}>
          {t('battle_assistant_plaza_sort_latest')}
        </button>
        <button data-testid="plaza_sort_popular" onClick={() => setSortBy('popular')} style={chipStyle(sortBy === 'popular')}>
          {t('battle_assistant_plaza_sort_popular')}
        </button>
      </div>

      {items.length === 0 && !loading && !failed && (
        <div style={{ ...typography.body, color: colors.textTertiary, textAlign: 'center', padding: spacing.lg }}>
          {t('battle_assistant_plaza_empty')}
        </div>
      )}
      {items.length === 0 && failed && (
        <button
          data-testid="plaza_retry"
          onClick={() => fetchPage(1, true)}
          style={{ width: '100%', padding: spacing.md, borderRadius: borderRadius.md, border: `1px solid ${colors.border}`, background: colors.surface, color: colors.textSecondary, cursor: 'pointer', fontSize: 13 }}
        >
          {t('battle_assistant_plaza_load_failed')} · {t('retry')}
        </button>
      )}

      {items.map((lineup) => {
        const names = petNamesFromSnapshot(lineup.team_snapshot_json);
        return (
          <button
            key={lineup.id}
            data-testid="plaza_lineup_row"
            onClick={() => onPick(parseSnapshotMembers(lineup.team_snapshot_json), lineup.title)}
            style={{
              display: 'block',
              width: '100%',
              padding: 10,
              marginBottom: spacing.sm,
              borderRadius: borderRadius.r10,
              border: `1px solid ${colors.border}`,
              background: colors.surfaceSecondaryStrong,
              cursor: 'pointer',
              textAlign: 'left',
            }}
          >
            <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
              <span style={{ ...typography.body, color: colors.text, fontWeight: 600, flex: 1, minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                {lineup.title}
              </span>
              {lineup.author_name && (
                <span style={{ fontSize: 11, color: colors.textTertiary }}>{lineup.author_name}</span>
              )}
            </div>
            <div style={{ fontSize: 12, color: colors.textSecondary, marginTop: 2 }}>
              {names.length > 0 ? names.join('、') : t('battle_assistant_plaza_no_member')}
            </div>
          </button>
        );
      })}

      {hasMore && !loading && (
        <button
          data-testid="plaza_load_more"
          onClick={() => fetchPage(pageRef.current + 1, false)}
          style={{ width: '100%', padding: 10, borderRadius: borderRadius.md, border: `1px solid ${colors.borderStrong}`, background: colors.surface, color: colors.text, cursor: 'pointer', fontSize: 13 }}
        >
          {t('load_more')}
        </button>
      )}
      {loading && (
        <div style={{ textAlign: 'center', color: colors.textTertiary, fontSize: 13, padding: spacing.sm }}>…</div>
      )}
    </Modal>
  );
}
