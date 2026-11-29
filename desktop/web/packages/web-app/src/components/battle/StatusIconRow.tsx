// @theme-fixed: 战斗状态图标固定视觉语言（状态色/描边随游戏语义，不随应用主题；ADR-274 §9.21）
/**
 * 对战状态图标行（2026-10-14 用户验收反馈落地；BattleStage 共享 → 覆盖全部对战模式：
 * AI 对战 / 选秀挑战 / 在线匹配 / 自建房间 / 左右互搏，一处实现全模式生效）。
 *
 * 游戏形态：名词图鉴图标 + 层数角标（右下小数字）；**超 5 个**时只显示前 4 个 +
 * 圆圈包裹「…」按钮，点击弹出完整列表（图标 + 名称 + 层数/换算文本）。
 * 无图标条目（眩晕/麻痹等图鉴暂无图标）回退为紧凑文字 chip，不丢失信息。
 *
 * ✅ 符合 L1-003（UI 仅渲染）、L2-011（复用 statusIcons 纯映射）、L2-018（令牌化视觉）
 */
import { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { colors, borderRadius } from '@loyshowdown/shared-ui';
import { STATUS_COLORS } from '../../pages/battleView';
import {
  STATUS_ICON_FILE, statBuffIconFile, markIconFile, markIconFileByType, markLabelByType,
  statusIconUrl, loadEffectIconOverrides, overrideIconUrl,
} from '../../core/statusIcons';

/** 单条状态（图标或文字兜底） */
export interface StatusItem {
  key: string;
  /** 展示名（异常状态中文名 / 属性 label / 印记名） */
  name: string;
  stacks: number;
  /** 图标 URL；null = 文字 chip 兜底 */
  iconUrl: string | null;
  /** 换算展示文本（属性 buff 的「物攻+100%」；异常/印记无则 undefined） */
  display?: string;
  color: string;
}

// 2026-10-14 用户拍板：超过 6 个折叠（前 5 个图标 + 圆圈「…」）
const MAX_VISIBLE = 6;
const COLLAPSE_KEEP = 5;

/** 异常状态 status_type → 中文名（与 STATUS_COLORS 键同源） */
const STATUS_LABEL: Record<string, string> = {
  poison: '中毒',
  burn: '灼烧',
  freeze: '冻结',
  parasite: '寄生',
  stun: '眩晕',
  paralysis: '麻痹',
};

/** 图标瓦片（图标 + 右下层数角标；失败回落首字圆） */
function IconTile({ item, onOpenList }: { item: StatusItem; onOpenList?: () => void }) {
  const [failed, setFailed] = useState(false);
  const num = item.stacks > 1 ? String(item.stacks) : '';
  return (
    <span
      data-testid={`status_icon_${item.key}`}
      title={`${item.name}${item.stacks > 1 ? `×${item.stacks}` : ''}`}
      onClick={onOpenList}
      style={{
        position: 'relative',
        width: 22,
        height: 22,
        flexShrink: 0,
        display: 'inline-flex',
        alignItems: 'center',
        justifyContent: 'center',
        borderRadius: borderRadius.r6,
        background: failed ? 'rgba(0,0,0,0.35)' : 'transparent',
        cursor: onOpenList ? 'pointer' : 'default',
      }}
    >
      {item.iconUrl && !failed ? (
        <img src={item.iconUrl} alt={item.name} onError={() => setFailed(true)} style={{ width: 20, height: 20, objectFit: 'contain' }} />
      ) : (
        <span style={{ fontSize: 10, fontWeight: 700, color: '#FFFFFF' }}>{item.name.slice(0, 2)}</span>
      )}
      {num && (
        <span
          style={{
            position: 'absolute',
            right: -4,
            bottom: -4,
            minWidth: 12,
            height: 12,
            padding: '0 2px',
            borderRadius: borderRadius.round,
            background: 'rgba(0,0,0,0.72)',
            color: '#FFFFFF',
            fontSize: 10,
            fontWeight: 800,
            lineHeight: '12px',
            textAlign: 'center',
          }}
        >
          {num}
        </span>
      )}
    </span>
  );
}

/** 折叠「…」圆钮（点击展开完整列表） */
function MoreDot({ onClick }: { onClick: () => void }) {
  return (
    <button
      type="button"
      data-testid="status_icon_more"
      aria-label="more-status"
      onClick={(e) => {
        e.stopPropagation();
        onClick();
      }}
      style={{
        width: 20,
        height: 20,
        borderRadius: '50%',
        border: `1.5px solid ${colors.textTertiary}`,
        background: 'rgba(0,0,0,0.30)',
        color: colors.textSecondary,
        fontSize: 11,
        fontWeight: 800,
        lineHeight: 1,
        cursor: 'pointer',
        flexShrink: 0,
      }}
    >
      …
    </button>
  );
}

/** 文字 chip 兜底（无图标条目；形态沿用旧 chips） */
function FallbackChip({ item }: { item: StatusItem }) {
  return (
    <span
      style={{
        padding: '1px 6px',
        borderRadius: borderRadius.sm,
        fontSize: 10,
        fontWeight: 600,
        background: 'rgba(0,0,0,0.25)',
        border: `1px solid ${item.color}`,
        color: item.color,
        maxWidth: 92,
        overflow: 'hidden',
        textOverflow: 'ellipsis',
        whiteSpace: 'nowrap',
      }}
      title={`${item.name}${item.display ? `（${item.display}）` : ''}${item.stacks > 1 ? ` ×${item.stacks}` : ''}`}
    >
      {item.display ?? item.name}{item.stacks > 1 ? `×${item.stacks}` : ''}
    </span>
  );
}

/** 状态图标行（异常状态 + 属性增益减益 + 印记；超 5 折叠） */
export function StatusIconRow({
  statusEffects,
  statBuffs,
  marks,
}: {
  statusEffects?: Array<{ status_type: string; stacks: number }>;
  statBuffs?: Array<{ label: string; stacks: number; kind: string; display?: string }>;
  marks?: Array<{ type: string; stacks: number; solid?: boolean }>;
}) {
  const { t } = useTranslation();
  const [listOpen, setListOpen] = useState(false);
  // 管理端覆盖映射（fail-soft：加载失败/未配置 → 空对象，走内置静态图标）
  const [overrides, setOverrides] = useState<Record<string, string>>({});
  useEffect(() => {
    let cancelled = false;
    void loadEffectIconOverrides().then((m) => {
      if (!cancelled && Object.keys(m).length > 0) setOverrides(m);
    });
    return () => {
      cancelled = true;
    };
  }, []);

  const items: StatusItem[] = [];
  for (const se of statusEffects ?? []) {
    const cn = STATUS_LABEL[se.status_type] ?? se.status_type;
    const file = STATUS_ICON_FILE[se.status_type] ?? null;
    items.push({
      key: `se-${se.status_type}`,
      name: cn,
      stacks: se.stacks,
      // 覆盖次序：管理端 override（引擎键 → 中文名双查）> 内置静态
      iconUrl: overrideIconUrl(overrides, se.status_type, cn)
        ?? (file ? statusIconUrl(file) : null),
      color: STATUS_COLORS[se.status_type] ?? colors.textTertiary,
    });
  }
  for (const b of statBuffs ?? []) {
    const file = statBuffIconFile(b.label, b.kind);
    items.push({
      key: `b-${b.label}-${b.kind}`,
      name: b.label,
      stacks: b.stacks,
      display: b.display,
      iconUrl: overrideIconUrl(overrides, b.label, `${b.label}${b.kind === 'debuff' ? '降低' : '增加'}`)
        ?? (file ? statusIconUrl(file) : null),
      color: b.kind === 'buff' ? '#4CAF50' : b.kind === 'debuff' ? '#F44336' : colors.textTertiary,
    });
  }
  for (const m of marks ?? []) {
    // 英文 MarkType 键优先（协议/引擎实际下发形态）；中文名规则兜底（旧数据/手工文本）。
    const file = markIconFileByType(m.type) ?? markIconFile(m.type);
    items.push({
      key: `m-${m.type}`,
      name: markLabelByType(m.type),
      stacks: m.stacks,
      iconUrl: overrideIconUrl(overrides, m.type) ?? (file ? statusIconUrl(file) : null),
      color: m.solid ? '#C62828' : '#0277BD',
    });
  }

  if (items.length === 0) return null;
  const overflow = items.length > MAX_VISIBLE;
  const visible = overflow ? items.slice(0, COLLAPSE_KEEP) : items;

  return (
    <div data-testid="status_icon_row" style={{ position: 'relative', display: 'flex', alignItems: 'center', flexWrap: 'wrap', gap: 6 }}>
      {visible.map((it) =>
        it.iconUrl ? (
          <IconTile key={it.key} item={it} onOpenList={overflow ? () => setListOpen(true) : undefined} />
        ) : (
          <FallbackChip key={it.key} item={it} />
        ),
      )}
      {overflow && <MoreDot onClick={() => setListOpen(true)} />}
      {listOpen && (
        <>
          <div onClick={() => setListOpen(false)} style={{ position: 'fixed', inset: 0, zIndex: 40 }} />
          <div
            data-testid="status_icon_list"
            style={{
              position: 'absolute',
              top: '100%',
              left: 0,
              marginTop: 4,
              minWidth: 200,
              maxWidth: 280,
              padding: 8,
              borderRadius: borderRadius.r10,
              background: colors.surface,
              border: `1px solid ${colors.borderStrong}`,
              boxShadow: '0 8px 24px rgba(0,0,0,0.3)',
              zIndex: 41,
              display: 'flex',
              flexDirection: 'column',
              gap: 4,
            }}
          >
            <div style={{ fontSize: 11, fontWeight: 700, color: colors.textSecondary, marginBottom: 2 }}>
              {t('battle_status_list_title', { count: items.length })}
            </div>
            {items.map((it) => (
              <div key={it.key} style={{ display: 'flex', alignItems: 'center', gap: 6, fontSize: 12, color: colors.text }}>
                <IconTile item={it} />
                <span style={{ fontWeight: 600 }}>{it.name}</span>
                {it.display && <span style={{ color: colors.textSecondary }}>{it.display}</span>}
                {it.stacks > 1 && <span style={{ color: it.color, fontWeight: 700 }}>×{it.stacks}</span>}
              </div>
            ))}
          </div>
        </>
      )}
    </div>
  );
}
