/**
 * TermRichText — 术语描述文本（对齐 Flutter term_description_text.dart）
 *
 * 解析描述中的术语标记为可点击高亮链接：
 * - `<desc_id=xxx>名词</>`：按 officialDescId 查术语
 * - `<term_uid=xxx>名词</>`：按 uid 查术语
 * - 无匹配数据时名词以弱化样式显示（保留视觉提示）
 *
 * 点击术语弹出极简居中弹窗（术语名 + 描述，描述递归解析，支持链式点击）。
 * 无标记文本直接原样渲染（零开销）。
 *
 * 2026-09-14 新增「术语动作槽」（renderTermAction）：弹窗标题行右侧可注入动作按钮（如「传动」
 * 可跳转到传动模拟页）。本包不依赖 react-router / i18next，故按钮由调用方注入（对齐 Toast 的 props 注入范式）。
 *
 * ✅ 符合 L1-003（纯展示组件）、L1-007/008（样式取自 tokens）
 */
import { useMemo, useState } from 'react';
import { createPortal } from 'react-dom';
import type { CSSProperties, ReactNode } from 'react';
import { colors, typography } from '../theme/tokens';

/** 术语条目（对齐 term_glossaries.json） */
export interface TermGlossaryEntry {
  uid: string;
  term: string;
  description: string;
  /** 官方描述 id（<desc_id=xxx> 标记用） */
  officialDescId?: number | null;
  /** 效果名词图标文件名（如 debuff_zhongdu.png，对应 assets/icons/buffs/，2026-08-24） */
  iconPath?: string | null;
  /** 展示分组（mark/buff/debuff/weather/other，BuffIcon 兜底色用） */
  displayGroup?: 'mark' | 'buff' | 'debuff' | 'weather' | 'other';
}

/** 术语标记正则（对齐 Flutter _termPattern） */
const TERM_PATTERN = /<(?:desc_id=(\d+)|term_uid=([^>]+))>([^<]+)<\/>/g;

export interface TermRichTextProps {
  /** 待解析文本（含 <desc_id=…> 标记） */
  text: string;
  /** 术语数据（应用层加载后传入） */
  terms: TermGlossaryEntry[];
  /** 文本样式 */
  style?: CSSProperties;
  /** 描述为空时的兜底文案（i18next 在本包不可达，调用方传 t('…')） */
  emptyDescriptionText?: string;
  /**
   * 术语弹窗「标题行右侧动作槽」渲染器（2026-09-14 新增）：
   * - 返回 null/undefined → 该术语无动作按钮（当前绝大多数术语如此，特例仅「传动」）
   * - 返回 ReactNode → 渲染到弹窗标题右侧（对齐 Flutter AlertDialog.title 的 Row + IconButton）
   * - 本包无 react-router / i18next，跳转与文案一律由调用方注入
   * - 递归透传：子术语弹窗（链式点击）同样可用
   */
  renderTermAction?: (entry: TermGlossaryEntry) => ReactNode;
}

/** 术语弹窗（极简：标题 + 递归描述，点击遮罩关闭） */
function TermPopup({
  entry,
  terms,
  emptyDescriptionText = '暂无详细解释',
  renderTermAction,
  onClose,
}: {
  entry: TermGlossaryEntry;
  terms: TermGlossaryEntry[];
  emptyDescriptionText?: string;
  renderTermAction?: (entry: TermGlossaryEntry) => ReactNode;
  onClose: () => void;
}) {
  // 标题行右侧动作按钮（无则整块不渲染，保持现有极简观感）
  const action = renderTermAction ? renderTermAction(entry) : null;
  return (
    <div
      style={{ position: 'fixed', inset: 0, background: 'rgba(0,0,0,0.4)', /* @theme-fixed: 术语弹层遮罩（固定不透明度） */ display: 'flex', alignItems: 'center', justifyContent: 'center', zIndex: 300, padding: 24 }}
      onClick={onClose}
    >
      <div
        onClick={(e) => e.stopPropagation()}
        style={{
          width: '100%',
          maxWidth: 420,
          background: colors.surface,
          borderRadius: 16,
          padding: '20px 24px',
        }}
      >
        <div style={{ display: 'flex', alignItems: 'center', gap: 8, marginBottom: 10 }}>
          <div style={{ ...typography.body, fontWeight: 600, color: colors.primary, flex: 1, minWidth: 0 }}>{entry.term}</div>
          {action}
        </div>
        <div style={{ ...typography.bodySmall, color: colors.text, lineHeight: 1.6 }}>
          <TermRichText
            text={entry.description || emptyDescriptionText}
            terms={terms}
            emptyDescriptionText={emptyDescriptionText}
            renderTermAction={renderTermAction}
          />
        </div>
      </div>
    </div>
  );
}

/** 术语富文本 */
export function TermRichText({ text, terms, style, emptyDescriptionText = '暂无详细解释', renderTermAction }: TermRichTextProps): React.ReactElement {
  const [active, setActive] = useState<TermGlossaryEntry | null>(null);

  // 索引（desc_id / uid 各一份，数据加载后只构建一次）
  const byDescId = useMemo(
    () => new Map(terms.filter((t) => t.officialDescId != null).map((t) => [t.officialDescId, t])),
    [terms],
  );
  const byUid = useMemo(() => new Map(terms.map((t) => [t.uid, t])), [terms]);

  // 无标记：直接渲染（性能优化，对齐 Flutter）
  if (!text || !text.includes('<')) return <span style={style}>{text}</span>;

  const parts: ReactNode[] = [];
  let last = 0;
  for (const m of text.matchAll(TERM_PATTERN)) {
    if (m.index! > last) parts.push(text.slice(last, m.index));
    const descId = m[1] ? Number(m[1]) : null;
    const uid = m[2] ?? null;
    const label = m[3];
    const entry = descId != null ? byDescId.get(descId) : uid ? byUid.get(uid) : undefined;
    if (entry) {
      parts.push(
        <span
          key={`${m.index}`}
          role="button"
          tabIndex={0}
          onClick={() => setActive(entry)}
          onKeyDown={(e) => {
            if (e.key === 'Enter' || e.key === ' ') {
              e.preventDefault();
              setActive(entry);
            }
          }}
          style={{
            color: colors.primary,
            textDecoration: 'underline',
            textUnderlineOffset: 3,
            cursor: 'pointer',
          }}
        >
          {label}
        </span>,
      );
    } else {
      // 无匹配：弱化显示（保留视觉提示，对齐 Flutter 半透明）
      parts.push(
        <span key={`${m.index}`} style={{ color: colors.primary, opacity: 0.5 }}>
          {label}
        </span>,
      );
    }
    last = m.index! + m[0].length;
  }
  if (last < text.length) parts.push(text.slice(last));

  return (
    <span style={style}>
      {parts}
      {/* 弹窗挂载到 body，避免 div 嵌套在 <p> 内（validateDOMNesting 警告） */}
      {active && createPortal(
        <TermPopup
          entry={active}
          terms={terms}
          emptyDescriptionText={emptyDescriptionText}
          renderTermAction={renderTermAction}
          onClose={() => setActive(null)}
        />,
        document.body,
      )}
    </span>
  );
}
