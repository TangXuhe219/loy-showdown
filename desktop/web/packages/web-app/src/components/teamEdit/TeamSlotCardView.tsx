// @theme-fixed: 槽位卡以属性色渐变起底（配色语义 = 精灵属性，不随主题改变色相）
/**
 * 槽位卡 · 只读展示层（2026-11-23 用户口径 / L1-016 单源）
 *
 * 为什么单列：阵容广场要「复用阵容编辑的队伍样式」，但编辑页的 `TeamSlotCard`
 * 绑定了拖拽/点击/悬停回调。把**纯展示**抽到这里，编辑态与只读态共用同一张卡，
 * 杜绝第三套样式（广场此前的 MemberBuildPanel 就是第二套，已定为要替换）。
 *
 * 形态（2026-11-24 用户复核修订）：
 * - **常显**：立绘（方形，不再通栏矮条）→ 名字 → **属性 / 血脉真图**（`TypeIcon` /
 *   `BloodlineIcon`，此前用色块圆点冒充）→ 4 技能格（图标 + 能耗角标 + **技能名带**）→ 定位标签
 * - **展开追加**：性格（粗体原名 + 一加一减）→ 个体（加点项名，不显示数值）
 * - 展开由**外部整体按钮**控制（无单卡按钮、无抓手）；默认展开（只读页要一次看全），
 *   收起后保留卡面信息（与编辑页卡面同形），不退回裸图标。
 *
 * 口径基准：Android 广场详情卡（名字 + TypeChip + 血脉 / 性格 / 个体 / 技能名）与分享图展开态
 * （`lineupShareCanvas` 同款信息列），三端收敛为同一信息集。
 *
 * ✅ 符合 L1-003（仅渲染）、L1-007/008（tokens）、L1-019（缺数据留占位，不编造）
 */
import type { CSSProperties, ReactElement } from 'react';
import { useTranslation } from 'react-i18next';
import {
  BloodlineIcon,
  TypeIcon,
  borderRadius,
  colors,
  spacing,
  teamCard,
  tint,
  typography,
} from '@loyshowdown/shared-ui';
import { SkillIconImage, costBadgeStyle } from './SkillSlotIcon';

/** 单技能展示数据（cost = 能耗；iconUrl 缺省 → 无色块占位）。 */
export interface TeamSlotViewSkill {
  name: string;
  cost: number | null;
  iconUrl?: string | null;
}

/** 槽位展示数据（编辑页 / 广场各自把自己的模型映射成这个形状）。 */
export interface TeamSlotViewData {
  kind: 'pet' | 'random' | 'empty';
  name: string;
  level?: number | null;
  artUrl?: string | null;
  /** 主属性 + 副属性（决定底色渐变与类型图标）。 */
  types: string[];
  /** 血脉：null = 首领血脉图标 / 字符串 = 系别血脉 / undefined = 快照无血脉信息（不渲染该项）。 */
  bloodlineType?: string | null;
  /** 4 个技能槽（null = 空槽）。 */
  skills: Array<TeamSlotViewSkill | null>;
  /** 性格原文（形如「保守 魔攻+ 物攻−」；null = 未设置）。 */
  nature?: string | null;
  /** 个体加点项名（通常 3 个；空数组 = 未设置）。 */
  ivLabels?: string[];
  /** 定位标签（**已 i18n 解析**的展示串；空数组 = 无定位）。 */
  positionTags?: string[];
  /** 随机槽指定属性名（kind='random' 时展示）。 */
  randomLabel?: string | null;
  /** 卡片主色（属性色）。 */
  tintColor: string;
}

export interface TeamSlotCardViewProps {
  data: TeamSlotViewData;
  /** 展开详情（由宿主整体按钮/手势控制）。 */
  expanded: boolean;
  /** 窄屏：内距与立绘收一档。 */
  compact?: boolean;
  onClick?: () => void;
}

/** 性格原文拆分：首段 = 原名（加粗），其余 = 一加一减。 */
export function splitNature(raw: string | null | undefined): { name: string; effect: string } {
  const text = (raw ?? '').trim();
  if (!text) return { name: '', effect: '' };
  const [first, ...rest] = text.split(/\s+/);
  return { name: first, effect: rest.join(' ') };
}

export function TeamSlotCardView({ data, expanded, compact = false, onClick }: TeamSlotCardViewProps): ReactElement {
  const { t } = useTranslation();
  const pad = compact ? teamCard.cardPaddingNarrow : teamCard.cardPaddingWide;
  // 立绘边长与编辑页卡面同档（编辑页 clamp(64px, 30cqi, 104px)；3 列布局下即 104）
  const artSize = compact ? 64 : 104;
  const nature = splitNature(data.nature);
  const skills = Array.from({ length: 4 }, (_, i) => data.skills[i] ?? null);
  const positionTags = data.positionTags ?? [];

  if (data.kind === 'empty') {
    return (
      <div
        data-testid="team_slot_view"
        data-kind="empty"
        style={{
          minHeight: 120,
          borderRadius: teamCard.cardRadius,
          border: `1px dashed ${colors.border}`,
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'center',
          ...typography.caption,
          color: colors.textTertiary,
        }}
      >
        {data.name}
      </div>
    );
  }

  const cardStyle: CSSProperties = {
    position: 'relative',
    display: 'flex',
    flexDirection: 'column',
    alignItems: 'center',
    gap: spacing.chip,
    width: '100%',
    height: '100%',
    minWidth: 0,
    padding: pad,
    borderRadius: teamCard.cardRadius,
    border: `1px solid ${colors.border}`,
    background: `linear-gradient(165deg, ${tint(data.tintColor, 14)} 0%, ${colors.surface} 72%)`,
    cursor: onClick ? 'pointer' : undefined,
    userSelect: 'none',
    touchAction: 'pan-y',
    boxSizing: 'border-box',
  };

  return (
    <article data-testid="team_slot_view" data-kind={data.kind} onClick={onClick} style={cardStyle}>
      {/* 立绘 / 随机槽占位：方形区域居中（用户 2026-11-24「图标还是压扁那么小的区域」——
          此前是通栏 84px 矮条，立绘被压扁居中出现大片空白） */}
      <div style={{ width: '100%', display: 'flex', alignItems: 'center', justifyContent: 'center', marginTop: 2 }}>
        {data.kind === 'random' ? (
          <span
            style={{
              width: artSize,
              height: artSize,
              borderRadius: borderRadius.r10,
              background: tint(data.tintColor, 22),
              display: 'flex',
              flexDirection: 'column',
              alignItems: 'center',
              justifyContent: 'center',
              gap: 2,
            }}
          >
            <span style={{ fontSize: 20, fontWeight: 800, color: colors.textTertiary }}>?</span>
            {data.randomLabel && (
              <span style={{ ...typography.tiny, color: colors.textSecondary }}>{data.randomLabel}</span>
            )}
          </span>
        ) : data.artUrl ? (
          <img
            src={data.artUrl}
            alt={data.name}
            loading="lazy"
            draggable={false}
            style={{
              width: artSize,
              height: artSize,
              objectFit: 'contain',
              filter: 'drop-shadow(0 4px 8px rgba(0,0,0,0.12))',
            }}
          />
        ) : (
          <span
            style={{
              width: artSize,
              height: artSize,
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'center',
              ...typography.h2,
              fontWeight: 700,
              color: colors.textSecondary,
            }}
          >
            {data.name.slice(0, 1)}
          </span>
        )}
      </div>

      {/* 名字（2026-11-24 用户口径：广场卡此前不显示精灵名） */}
      {data.kind === 'pet' && (
        <div
          style={{
            ...typography.body,
            fontWeight: 700,
            lineHeight: 1.3,
            maxWidth: '100%',
            overflow: 'hidden',
            textOverflow: 'ellipsis',
            whiteSpace: 'nowrap',
          }}
        >
          {data.name}
        </div>
      )}

      {/* 属性 / 血脉（真图；用户 2026-11-24：此前是色块圆点，不叫图标） */}
      <div
        data-testid="team_slot_view_types"
        style={{ display: 'flex', alignItems: 'center', justifyContent: 'center', gap: spacing.xs, minHeight: teamCard.typeIconSize }}
      >
        {data.types.map((type) => (
          <TypeIcon key={type} type={type} size={teamCard.typeIconSize} />
        ))}
        {data.bloodlineType !== undefined && (
          <>
            <span aria-hidden style={{ color: colors.textTertiary, fontSize: typography.tiny.fontSize, lineHeight: 1 }}>
              ·
            </span>
            <BloodlineIcon type={data.bloodlineType} size={teamCard.typeIconSize} />
          </>
        )}
      </div>

      {/* 4 技能格：图标 + 能耗角标 + 技能名带（常显——用户 2026-11-24「为什么不显示技能的文字」） */}
      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(4, minmax(0, 1fr))', gap: spacing.xs, width: '100%', marginTop: spacing.xs }}>
        {skills.map((skill, i) => (
          <div
            key={`skill-${i}`}
            data-testid="team_slot_view_skill"
            title={skill ? `${skill.name}${skill.cost != null ? ` · 能耗 ${skill.cost}` : ''}` : ''}
            style={{ display: 'flex', flexDirection: 'column', alignItems: 'stretch', minWidth: 0 }}
          >
            <span
              style={{
                position: 'relative',
                width: '100%',
                aspectRatio: '1',
                borderRadius: teamCard.skillIconRadius,
                border: `1px solid ${colors.border}`,
                background: skill ? colors.surface : 'transparent',
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'center',
                overflow: 'hidden',
              }}
            >
              {skill ? (
                <SkillIconImage
                  name={skill.name}
                  fallbackFontSize={typography.captionSecondary.fontSize}
                  style={{ width: '100%', height: '100%', objectFit: 'cover' }}
                />
              ) : (
                <span style={{ ...typography.captionSecondary, color: colors.textTertiary }}>—</span>
              )}
              {skill?.cost != null && (
                <span
                  style={{
                    position: 'absolute',
                    right: -3,
                    bottom: -3,
                    minWidth: teamCard.costBadgeSize,
                    height: teamCard.costBadgeSize,
                    borderRadius: borderRadius.round,
                    border: '1px solid transparent',
                    fontSize: teamCard.costBadgeFontSize,
                    fontWeight: 700,
                    lineHeight: `${teamCard.costBadgeSize - 2}px`,
                    textAlign: 'center',
                    ...costBadgeStyle(skill.cost),
                  }}
                >
                  {skill.cost}
                </span>
              )}
            </span>
            {/* 技能名带（对齐分享图展开态：图标下方整格宽底色带）
                2026-11-24 用户口径（复核）：**收起态不展示技能名称**，只在展开时出现
                （收起 = 立绘/名字/属性血脉/4 技能图标，不退回裸图标） */}
            {expanded && (
              <span
                style={{
                  width: '100%',
                  marginTop: 2,
                  padding: 0,
                  background: skill ? tint(colors.primary, 12) : 'transparent',
                  textAlign: 'center',
                  fontSize: compact ? 8 : typography.tiny.fontSize,
                  lineHeight: 1.5,
                  letterSpacing: compact ? -0.2 : 0,
                  color: skill ? colors.text : colors.textTertiary,
                  whiteSpace: 'nowrap',
                  overflow: 'hidden',
                  textOverflow: 'ellipsis',
                  boxSizing: 'border-box',
                }}
              >
                {skill ? skill.name : '—'}
              </span>
            )}
          </div>
        ))}
      </div>

      {/* 定位标签（2026-11-24 用户口径：**收起态不展示**，展开时出现；标签串由宿主 i18n 解析后传入） */}
      {expanded && positionTags.length > 0 && (
        <div
          data-testid="team_slot_view_tags"
          style={{ display: 'flex', flexWrap: 'wrap', justifyContent: 'center', gap: 3, marginTop: 'auto', width: '100%' }}
        >
          {positionTags.map((tag) => (
            <span
              key={tag}
              style={{
                fontSize: typography.tiny.fontSize,
                lineHeight: 1.4,
                padding: `${spacing.chip}px ${spacing.s6}px`,
                borderRadius: borderRadius.round,
                background: tint(colors.primary, 10),
                color: colors.primary,
                whiteSpace: 'nowrap',
                maxWidth: '100%',
                overflow: 'hidden',
                textOverflow: 'ellipsis',
              }}
            >
              {tag}
            </span>
          ))}
        </div>
      )}

      {/* 展开追加：性格 / 个体（默认展开；收起后卡面信息不缩水） */}
      <div
        data-testid="team_slot_view_detail"
        aria-hidden={!expanded}
        style={{
          width: '100%',
          marginTop: expanded ? spacing.xs : 0,
          paddingTop: expanded ? spacing.xs : 0,
          borderTop: `1px dashed ${expanded ? colors.border : 'transparent'}`,
          display: expanded ? 'block' : 'none',
        }}
      >
        {nature.name && (
          <div style={{ display: 'flex', alignItems: 'baseline', gap: spacing.s6, ...typography.captionSecondary }}>
            <span style={{ fontWeight: 700, color: colors.text }}>{t('team_slot_nature_label')}</span>
            <span style={{ fontWeight: 700, color: colors.textSecondary }}>{nature.name}</span>
            <span style={{ color: colors.textSecondary }}>{nature.effect}</span>
          </div>
        )}
        {(data.ivLabels?.length ?? 0) > 0 && (
          <div style={{ display: 'flex', alignItems: 'baseline', gap: spacing.s6, ...typography.captionSecondary }}>
            <span style={{ fontWeight: 700, color: colors.text }}>{t('team_slot_iv_label')}</span>
            <span style={{ color: colors.textSecondary }}>{data.ivLabels!.join(' ')}</span>
          </div>
        )}
      </div>
    </article>
  );
}
