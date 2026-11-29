/**
 * 效果名词页（对齐 Flutter TermGlossaryPage）
 *
 * - 5 个 Tab：印记 / 增益 / 减益 / 天气 / 其他（对齐 TermDisplayGroup）
 * - 分组说明 + 术语卡列表（图标 + 标题 + 描述）
 * - 顶部搜索框（当前分组内关键词过滤，含别名）
 * - 点击术语跳转到术语详情页（/terms/:uid）
 * - 2026-08-24 数据接全：改用完整克制表 221 条数据（loadTermGlossaryList，与 Flutter/Android
 *   服务端 data/term_glossaries 同源），弃用 10 条静态种子；BuffIcon 真实图标
 * - 2026-09-08 会话Z：列表卡描述接 TermRichText 富文本（W-T0-5 残半收口，对齐详情页）；
 *   搜索补拼音全拼/首字母过滤（ADR-121 起统一走 core/search/searchCore，#15 残半收口）
 * - 符合 L1-003（UI 仅渲染，数据来自 termGlossary 数据层）
 */
import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import { colors, spacing, typography, HarmonyCard, BuffIcon, TermRichText, Skeleton, borderRadius } from '@loyshowdown/shared-ui';
import type { TermGlossaryEntry } from '@loyshowdown/shared-ui';
import { TERM_GROUPS, loadTermGlossaryList, loadTermGlossaryEntries, buffIconUrl, type TermGlossary } from '../data/termGlossary';
import { filterItems, parseKeywords } from '../core/search/searchCore';
// 「传动」术语跳转按钮（弹窗标题行右侧图标按钮；非「传动」术语不渲染）
import { TermTransmissionAction } from '../components/term/TermTransmissionAction';

/** 效果名词 */
export default function TermGlossaryPage() {
  const { t } = useTranslation();
  const [tab, setTab] = useState<string>('mark');
  const [query, setQuery] = useState(''); // 已提交搜索词（D20 对齐 Flutter：回车触发）
  const [inputValue, setInputValue] = useState('');
  const [terms, setTerms] = useState<TermGlossary[] | null>(null);
  /** 加载失败标记（P1-14：失败态区分于空态，提供重试） */
  const [loadError, setLoadError] = useState(false);
  const [reloadTick, setReloadTick] = useState(0);
  // 术语条目集合（列表卡描述 TermRichText 标记解析用，W-T0-5 残半收口；传参方式同详情页）
  const [entries, setEntries] = useState<TermGlossaryEntry[]>([]);

  useEffect(() => {
    loadTermGlossaryEntries().then(setEntries).catch(() => setEntries([]));
  }, []);

  useEffect(() => {
    let alive = true;
    setTerms(null);
    setLoadError(false);
    loadTermGlossaryList()
      .then((list) => {
        if (alive) setTerms(list);
      })
      .catch(() => {
        if (alive) setLoadError(true);
      });
    return () => {
      alive = false;
    };
  }, [reloadTick]);

  const group = TERM_GROUPS.find((g) => g.key === tab) ?? TERM_GROUPS[0];
  // D20 对齐 Flutter termGlossaryPage._filterTerms 的多关键词过滤；2026-10-04 接统一口径
  // （core/search/searchCore.filterItems：先 AND、全空回退 OR 按命中数降序）
  const keywords = parseKeywords(query);
  // v47 过滤规则（对齐 Flutter termGlossaryByDisplayGroupProvider）：
  // 仅展示 isRealTerm=true 的真洛克王国 PVP 术语；PVE 专用名词（魔力之赐、安妮商店等）隐藏。
  // 弹窗/描述链接不过滤（termGlossaryMapByDescIdProvider 语义，PVE 术语仍可点开查看）
  const realTerms = (terms ?? []).filter((t) => t.isRealTerm);
  const groupTerms = realTerms.filter((t) => t.group === group.key);
  // 统一搜索核心（ADR-121）：字段=术语名/描述/别名（全半角归一 + 拼音 + 多词），口径与全应用一致
  const filtered = filterItems(groupTerms, query, (t) => [t.term, t.description, ...t.alias]);

  return (
    <div style={{ padding: spacing.xl }}>
      {/* 标题 + 搜索框（对齐 Flutter AppBar：搜索框常驻右上角） */}
      <div style={{ display: 'flex', alignItems: 'baseline', gap: spacing.md, marginBottom: spacing.md, flexWrap: 'wrap' }}>
        <h1 data-testid="terms_title" style={{ ...typography.h2, color: colors.text }}>
          {t('tools_terms')}
        </h1>
        <span data-testid="terms_count" style={{ fontSize: 12, color: colors.textSecondary }}>
          {terms ? `${realTerms.length} ${t('term_glossary_count_suffix')}` : t('loading')}
        </span>
        <input
          data-testid="terms_search"
          type="search"
          placeholder={t('search_hint')}
          value={inputValue}
          onChange={(e) => {
            const v = e.target.value;
            setInputValue(v);
            // 清空立即恢复全量（对齐 Flutter onClear）
            if (v === '') setQuery('');
          }}
          onKeyDown={(e) => {
            // 回车提交搜索词（对齐 Flutter onSubmitted）
            if (e.key === 'Enter') setQuery(inputValue);
          }}
          style={{
            flex: 1,
            minWidth: 200,
            maxWidth: 360,
            padding: '10px 14px',
            borderRadius: borderRadius.round,
            border: `1px solid ${colors.border}`,
            background: colors.surface,
            fontSize: 13,
            color: colors.text,
            outline: 'none',
          }}
        />
      </div>

      {/* 5 分组 Tab（对齐 Flutter HarmonyTabBar：印记/增益/减益/天气/其他） */}
      <div data-testid="terms_tabs" style={{ display: 'flex', gap: 4, borderBottom: `1px solid ${colors.border}`, marginBottom: spacing.lg, overflowX: 'auto' }}>
        {TERM_GROUPS.map((g) => (
          <button
            key={g.key}
            onClick={() => setTab(g.key)}
            style={{
              padding: '10px 18px',
              border: 'none',
              borderBottom: `2px solid ${tab === g.key ? colors.primary : 'transparent'}`,
              background: 'transparent',
              color: tab === g.key ? colors.primary : colors.textSecondary,
              fontWeight: tab === g.key ? 600 : 400,
              fontSize: 14,
              cursor: 'pointer',
              whiteSpace: 'nowrap',
            }}
          >
            {g.label}
            {terms && (
              <span style={{ fontSize: 11, marginLeft: 4, opacity: 0.7 }}>
                {realTerms.filter((t) => t.group === g.key).length}
              </span>
            )}
          </button>
        ))}
      </div>

      {/* 分组说明卡（对齐 Flutter 分类说明卡：一句话定义当前 Tab） */}
      <div data-testid="group_desc" style={{ padding: '12px 16px', borderRadius: borderRadius.lg, background: colors.surfaceSecondaryStrong, marginBottom: spacing.md, fontSize: 13, color: colors.textSecondary, lineHeight: 1.6 }}>
        {group.description}
      </div>

      {/* 术语卡列表 */}
      {loadError ? (
        <div data-testid="terms_error" style={{ padding: spacing.xl, textAlign: 'center', fontSize: 13 }}>
          <div style={{ color: colors.error }}>{t('term_glossary_load_failed')}</div>
          <button
            type="button"
            data-testid="terms_retry"
            onClick={() => setReloadTick((v) => v + 1)}
            style={{
              marginTop: spacing.md,
              padding: '6px 20px',
              borderRadius: borderRadius.md,
              border: `1px solid ${colors.border}`,
              background: colors.surface,
              color: colors.text,
              cursor: 'pointer',
              fontSize: 13,
            }}
          >
            {t('retry')}
          </button>
        </div>
      ) : terms === null ? (
        // 加载中骨架屏（对齐 term_glossary_page.dart _TermListSkeleton：5 张术语卡骨架，说明卡区已在上方常驻渲染）
        <div data-testid="terms_skeleton" style={{ display: 'flex', flexDirection: 'column', gap: spacing.sm }}>
          {Array.from({ length: 5 }, (_, i) => (
            <HarmonyCard key={i} variant="standard" style={{ padding: '14px 16px' }}>
              <Skeleton width={120} height={18} style={{ marginBottom: 6 }} />
              <Skeleton width="100%" height={12} style={{ marginBottom: 4 }} />
              <Skeleton width={240} height={12} />
            </HarmonyCard>
          ))}
        </div>
      ) : (
        <div data-testid="terms_list" style={{ display: 'flex', flexDirection: 'column', gap: spacing.sm }}>
          {filtered.map((t) => (
            <Link key={t.uid} to={`/terms/${t.uid}`} data-testid="term_card" style={{ textDecoration: 'none' }}>
              <HarmonyCard variant="standard" style={{ padding: '14px 16px', display: 'flex', gap: spacing.md, alignItems: 'center' }}>
                <BuffIcon iconUrl={buffIconUrl(t.iconPath)} name={t.term} displayGroup={t.group} size={40} />
                <div style={{ flex: 1, minWidth: 0 }}>
                  <div style={{ ...typography.body, fontWeight: 600, color: colors.text, marginBottom: 4 }}>{t.term}</div>
                  <div style={{ ...typography.caption, color: colors.textSecondary, lineHeight: 1.6 }}>
                    {/* W-T0-5 残半收口：描述富文本（<desc_id>/<term_uid> 标记可点击，对齐详情页） */}
                    <TermRichText
                      text={t.description}
                      terms={entries}
                      style={{ color: colors.textSecondary }}
                      renderTermAction={(entry) => <TermTransmissionAction entry={entry} />}
                    />
                  </div>
                </div>
              </HarmonyCard>
            </Link>
          ))}
          {terms && filtered.length === 0 &&
            // 空态分流：有搜索词=无匹配；无搜索词=该分组本身暂无术语（对齐 Flutter term_glossary_page 空分组文案）
            (keywords.length > 0 ? (
              <div data-testid="terms_empty" style={{ padding: spacing.xl, textAlign: 'center', color: colors.textSecondary, fontSize: 13 }}>
                {t('term_glossary_no_match')}
              </div>
            ) : (
              <div data-testid="terms_group_empty" style={{ padding: spacing.xl, textAlign: 'center', color: colors.textSecondary, fontSize: 13 }}>
                {t('term_glossary_group_empty', { group: group.label })}
              </div>
            ))}
        </div>
      )}
    </div>
  );
}
