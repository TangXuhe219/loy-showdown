/**
 * SpeedPositionPanel — 速度定位浮窗（置顶横条浮窗，主要用于调整该精灵的速度配置）
 *
 * 入口（ADR-314，2026-11-08）：
 * - **搜索提交**命中形态（原地口径 2026-09-13）——命中多个形态时顶部出形态瓦片行；
 * - **点击速度线瓦片**——以该形态为目标打开（单个目标，不出形态瓦片行）。
 *
 * 图鉴入口 = 头部**立绘**（ADR-314 D2）：点头像经 [onOpenDetail] 交给页面跳图鉴（带形态上下文），
 * 精灵名文本不可点（避免同一行两个可点语义）；进入前页面会落一份页面态快照，返回时还原。
 *
 * 职责边界（2026-09-13 用户确认口径）：
 * - 浮窗只承担「配置调整 + 定位摘要 + 对比入口」；速度线的完整视觉呈现由页面承担
 *   （色阶条 / 区间列表 / 同速分组 / 精灵瓦片均在 SpeedRankingPage 上），浮窗内不再重复画速度轴。
 * - 定位摘要 = 「前 N%」百分位徽标（比名次更直观，置于左侧主色淡底）+ 满速线名次文本（辅助细节）。
 * - 浮窗内可调性格三档（加速 / 中性 / 减速，默认加速）与速度个体（0/7/8/9/10，默认 10），
 *   改动实时刷新速度值、定位摘要，并经 [onPositionChange] 上报页面使定位标记行同步移动。
 * - 另可填「速度加成」（固定值 / 百分比二选一），叠加在配置速度之上作为推演最终速度
 *   （用户确认口径：先算配置速度再叠加；满速参照轴不变），改动同样实时联动定位与上报。
 * - 同一搜索词可能命中多个形态（首领 / 变体），浮窗顶部提供形态瓦片行，点击即切换定位目标
 *   （切换后性格 / 个体 / 加成回到默认值）。
 * - 浮窗内含「和单精灵对比」入口，进入两两对比。
 *
 * 视觉形态对齐队伍编辑页的技能详情浮窗（SkillDetailPopup）：`position: fixed` 顶部居中横条、
 * 圆角 12、主色淡描边、zIndex 300（高于页面内容，不被 sticky 色阶条遮挡）。
 *
 * 参照轴口径：由页面按当前筛选条件（属性 / 特征 / 查看模式）构建的满速降序形态列表，
 * 不硬限制形态范围；满速基准 = 性格加速 + 速度个体 10，与速度线排行同源（speedRanking.ts）。
 *
 * 数值计算全部走 core/speedCompareCore 纯函数（本组件只做渲染与本地档位状态）。
 *
 * ✅ 符合 L1-003（UI 仅渲染）、L1-007/008（颜色/间距/阴影取自 shared-ui tokens）
 */
import { useEffect, useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { colors, shadows, spacing, tint, borderRadius } from '@loyshowdown/shared-ui';
import { petAvatarUrl } from '../../data/petCatalog';
import {
  applySpeedBonus,
  computeConfiguredSpeed,
  DEFAULT_SPEED_BONUS,
  DEFAULT_SPEED_IV,
  DEFAULT_SPEED_NATURE,
  locateOnSpeedLine,
  type PetFormMatch,
  type SpeedBonus,
  type SpeedNatureLevel,
  type SpeedPositionInfo,
  type SpeedReferencePoint,
  type SpeedSideInput,
} from '../../core/speedCompareCore';
import { SpeedBonusInput } from './SpeedBonusInput';
import { SpeedConfigSelector } from './SpeedConfigSelector';

/** 浮窗初值（ADR-314 D3：从图鉴返回还原时由页面传入；缺省 = 默认档位） */
export interface SpeedPanelInitialState {
  /** 活动形态下标（多命中时用户切过形态；越界/缺省回落 defaultMatchIndex） */
  index?: number;
  natureLevel: SpeedNatureLevel;
  ivUserView: number;
  bonus: SpeedBonus;
}

interface Props {
  /** 搜索命中的全部形态（默认选中默认形态；多于 1 个时浮窗内出瓦片行供切换） */
  matches: PetFormMatch[];
  /** 满速降序参照轴（页面按当前筛选条件构建） */
  reference: SpeedReferencePoint[];
  /** 打开两两对比（带上当前配置作为 A 侧初值） */
  onCompare: (side: SpeedSideInput) => void;
  /** 当前定位（形态 + 配置速度）变化时上报页面（页面据此插定位标记行并自动滚动）；父级请用 useCallback 稳定引用 */
  onPositionChange: (position: SpeedPositionInfo) => void;
  /** 点击头部立绘 → 进图鉴（ADR-314 D2；页面负责跳转 + 落返回快照） */
  onOpenDetail: (side: SpeedSideInput, index: number) => void;
  onClose: () => void;
  /** 还原初值（仅「从图鉴返回」时由页面传入；不传 = 默认档位） */
  initialState?: SpeedPanelInitialState;
}

/** 默认展示的命中形态下标：优先该家族的主形态，其次无形态名的形态，最后取第一个。 */
function defaultMatchIndex(matches: PetFormMatch[]): number {
  const byMainForm = matches.findIndex((m) => m.form.formId === m.family.mainForm.formId);
  if (byMainForm >= 0) return byMainForm;
  const byNoFormName = matches.findIndex((m) => !m.form.formName);
  return byNoFormName >= 0 ? byNoFormName : 0;
}

/** 形态展示名（有形态名时「精灵名 · 形态名」） */
function matchLabel(m: PetFormMatch): string {
  return m.form.formName ? `${m.form.petName} · ${m.form.formName}` : m.form.petName;
}

/** 形态瓦片行（浮窗内切换定位目标；横向滚动，选中态主色描边 + 主色淡底） */
function FormTiles({
  matches,
  activeIndex,
  onSelect,
}: {
  matches: PetFormMatch[];
  activeIndex: number;
  onSelect: (index: number) => void;
}) {
  return (
    <div
      data-testid="speed_position_forms"
      style={{ display: 'flex', gap: spacing.xs, overflowX: 'auto', paddingBottom: 2 }}
    >
      {matches.map((m, i) => {
        const selected = i === activeIndex;
        const avatar = petAvatarUrl(m.family.name, m.form);
        return (
          <button
            key={`${m.family.id}-${m.form.formId}`}
            type="button"
            data-testid={`speed_position_form_${m.family.id}_${m.form.formId}`}
            aria-pressed={selected}
            title={matchLabel(m)}
            onClick={() => onSelect(i)}
            style={{
              display: 'flex',
              flexDirection: 'column',
              alignItems: 'center',
              gap: 2,
              width: 56,
              flexShrink: 0,
              padding: '4px 2px',
              cursor: 'pointer',
              border: `1px solid ${selected ? colors.primary : 'transparent'}`,
              borderRadius: borderRadius.md,
              background: selected ? tint(colors.primary, 10) : 'transparent',
            }}
          >
            {avatar ? (
              <img
                src={avatar}
                alt={m.form.petName}
                loading="lazy"
                decoding="async"
                width={36}
                height={36}
                style={{ width: 36, height: 36, borderRadius: borderRadius.md, objectFit: 'cover' }}
              />
            ) : (
              <span
                style={{
                  width: 36,
                  height: 36,
                  borderRadius: borderRadius.md,
                  background: colors.surfaceSecondary,
                  color: colors.textSecondary,
                  display: 'inline-flex',
                  alignItems: 'center',
                  justifyContent: 'center',
                  fontSize: 14,
                }}
              >
                {m.form.petName.charAt(0)}
              </span>
            )}
            <span
              style={{
                width: '100%',
                fontSize: 10,
                textAlign: 'center',
                color: selected ? colors.primary : colors.textSecondary,
                whiteSpace: 'nowrap',
                overflow: 'hidden',
                textOverflow: 'ellipsis',
              }}
            >
              {m.form.formName || m.form.petName}
            </span>
          </button>
        );
      })}
    </div>
  );
}

/** 速度定位浮窗 */
export function SpeedPositionPanel({
  matches,
  reference,
  onCompare,
  onPositionChange,
  onOpenDetail,
  onClose,
  initialState,
}: Props) {
  const { t } = useTranslation();
  // 当前定位的命中形态：默认取默认形态（主形态 / 无形态名者；用户确认口径）；
  // 还原时取页面传入的活动下标（越界回落默认，防数据包热更后下标失效）
  const [index, setIndex] = useState(() => {
    const wanted = initialState?.index;
    return typeof wanted === 'number' && wanted >= 0 && wanted < matches.length
      ? wanted
      : defaultMatchIndex(matches);
  });
  // 档位本地状态：性格默认加速、速度个体默认 10（用户确认口径）；还原时取初值
  const [natureLevel, setNatureLevel] = useState<SpeedNatureLevel>(
    initialState?.natureLevel ?? DEFAULT_SPEED_NATURE,
  );
  const [ivUserView, setIvUserView] = useState<number>(initialState?.ivUserView ?? DEFAULT_SPEED_IV);
  // 速度加成（用户推演参数）：默认固定值 0 且百分比 0（无加成）
  const [bonus, setBonus] = useState<SpeedBonus>(initialState?.bonus ?? DEFAULT_SPEED_BONUS);

  const match = matches[Math.min(index, matches.length - 1)];

  /** 切换定位目标：档位回到默认值（不同形态的配置互不沿用） */
  const selectForm = (i: number) => {
    setIndex(i);
    setNatureLevel(DEFAULT_SPEED_NATURE);
    setIvUserView(DEFAULT_SPEED_IV);
    setBonus(DEFAULT_SPEED_BONUS);
  };

  /** 推演最终速度 = 配置速度（性格 + 个体）叠加用户加成（先配置后叠加，用户确认口径） */
  const speed = useMemo(
    () => applySpeedBonus(computeConfiguredSpeed(match.form.baseStats, natureLevel, ivUserView), bonus),
    [match.form.baseStats, natureLevel, ivUserView, bonus],
  );
  /** 满速基准（加速 + 个体 10），与速度线排行同源口径 */
  const fullSpeed = useMemo(
    () => computeConfiguredSpeed(match.form.baseStats, DEFAULT_SPEED_NATURE, DEFAULT_SPEED_IV),
    [match.form.baseStats],
  );
  const location = useMemo(() => locateOnSpeedLine(reference, speed), [reference, speed]);
  /**
   * 「前 N%」定位文案：percentile = 已超越的形态占比（越高越快），
   * 换算为「前 N%」= 100 - percentile（至少保留「前 1%」，避免最快形态显示成「前 0%」）。
   */
  const topPercent = Math.max(1, 100 - location.percentile);
  /** 大号速度值文案：任一项加成非 0 时口径变为「推演速度」，均为 0 时仍为「当前配置速度」 */
  const speedLabelKey =
    bonus.flat !== 0 || bonus.percent !== 0
      ? 'speed_compare_simulated_speed'
      : 'speed_compare_configured_speed';
  const avatar = petAvatarUrl(match.family.name, match.form);

  /** 上报当前定位给页面：搜索命中 / 切换形态 / 改性格 / 改个体 / 改加成都会触发，
   * 页面据此插入定位标记行并滚动到该位置（浮窗关闭时由页面清理，无需卸载上报）。 */
  useEffect(() => {
    onPositionChange({ family: match.family, form: match.form, speed });
  }, [onPositionChange, match.family, match.form, speed]);

  return (
    <div
      data-testid="speed_position_panel"
      role="dialog"
      aria-label={t('speed_compare_position_title')}
      style={{
        position: 'fixed',
        // 桌面壳层（Web 宽屏 / Windows）有常驻顶部导航：`position: fixed` 的 top 相对**视口**，
        // 原固定 8 会让浮窗头部（精灵头像 / 名称 / 速度）落在导航条下方被遮住——头像点不到
        // （2026-11-08 ADR-314 实点发现）。壳层契约变量 `--loy-top-inset` = 导航实际占位，
        // 移动端为 0px 故行为不变；高度同步扣掉该占位，避免底部按钮被顶出屏幕。
        top: 'calc(var(--loy-top-inset, 0px) + 8px)',
        left: '50%',
        transform: 'translateX(-50%)',
        width: 'calc(100% - 32px)',
        maxWidth: 640,
        maxHeight: 'calc(84vh - var(--loy-top-inset, 0px))',
        overflowY: 'auto',
        zIndex: 300,
        background: colors.surface,
        borderRadius: borderRadius.lg,
        border: `1px solid ${tint(colors.primary, 40)}`,
        boxShadow: shadows.lg,
        padding: spacing.md,
        display: 'flex',
        flexDirection: 'column',
        gap: spacing.sm,
      }}
    >
      {/* 头部：立绘（= 图鉴入口，ADR-314 D2）+ 精灵名/形态名 + 配置速度 + 关闭 */}
      <div style={{ display: 'flex', alignItems: 'center', gap: spacing.sm }}>
        {avatar ? (
          <button
            type="button"
            data-testid="speed_position_open_detail"
            aria-label={t('speed_position_open_detail')}
            title={t('speed_position_open_detail')}
            onClick={() =>
              onOpenDetail({ family: match.family, form: match.form, natureLevel, ivUserView, bonus }, index)
            }
            style={{
              padding: 0,
              border: 'none',
              background: 'transparent',
              cursor: 'pointer',
              flexShrink: 0,
              lineHeight: 0,
              borderRadius: borderRadius.r10,
            }}
          >
            <img
              src={avatar}
              alt={match.form.petName}
              width={44}
              height={44}
              style={{ width: 44, height: 44, borderRadius: borderRadius.r10, objectFit: 'cover' }}
            />
          </button>
        ) : null}
        <div style={{ minWidth: 0, flex: 1 }}>
          <div style={{ fontSize: 15, fontWeight: 600, color: colors.text, whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>
            {matchLabel(match)}
          </div>
          <div style={{ fontSize: 11, color: colors.textTertiary }}>
            {t('speed_compare_full_speed')} {fullSpeed}
          </div>
        </div>
        <div style={{ textAlign: 'right', flexShrink: 0 }}>
          <div style={{ fontSize: 24, fontWeight: 700, color: colors.primary, lineHeight: 1.1 }}>{speed}</div>
          <div style={{ fontSize: 10, color: colors.textTertiary }}>{t(speedLabelKey)}</div>
        </div>
        <button
          type="button"
          data-testid="speed_position_close"
          aria-label={t('speed_compare_close')}
          onClick={onClose}
          style={{
            width: 28,
            height: 28,
            flexShrink: 0,
            borderRadius: '50%',
            border: `1px solid ${colors.border}`,
            background: colors.surface,
            color: colors.textSecondary,
            cursor: 'pointer',
            fontSize: 13,
            lineHeight: 1,
          }}
        >
          ✕
        </button>
      </div>

      {/* 形态瓦片行（同一搜索词命中多个形态时供切换，如首领 / 变体；单个命中不显示） */}
      {matches.length > 1 ? <FormTiles matches={matches} activeIndex={index} onSelect={selectForm} /> : null}

      {/* 定位摘要：「前 N%」百分位徽标（更直观）+ 满速线名次（辅助细节） */}
      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: spacing.sm }}>
        <span
          data-testid="speed_position_top_percent"
          style={{
            fontSize: 13,
            fontWeight: 600,
            color: colors.primary,
            background: tint(colors.primary, 12),
            borderRadius: borderRadius.md,
            padding: '2px 10px',
          }}
        >
          {t('speed_compare_top_percent_format', { percent: topPercent })}
        </span>
        <span style={{ fontSize: 11, color: colors.textTertiary }} data-testid="speed_position_rank">
          {t('speed_compare_rank_format', { rank: location.rank, total: location.total })}
        </span>
      </div>

      {/* 配置档位（性格三档 + 速度个体 0/7/8/9/10） */}
      <SpeedConfigSelector
        natureLevel={natureLevel}
        ivUserView={ivUserView}
        onNatureChange={setNatureLevel}
        onIvChange={setIvUserView}
        testIdPrefix="position"
      />

      {/* 速度加成（固定值 + 百分比两组独立、可同时生效；用户推演参数，叠加在配置速度之上） */}
      <SpeedBonusInput bonus={bonus} onChange={setBonus} testIdPrefix="position" />

      {/* 单精灵对比入口（A 侧带当前配置） */}
      <button
        type="button"
        data-testid="speed_position_compare"
        onClick={() => onCompare({ family: match.family, form: match.form, natureLevel, ivUserView, bonus })}
        style={{
          alignSelf: 'flex-end',
          marginTop: spacing.xs,
          padding: '8px 20px',
          borderRadius: borderRadius.md,
          border: 'none',
          background: colors.primary,
          color: '#FFFFFF',
          cursor: 'pointer',
          fontSize: 13,
          fontWeight: 600,
        }}
      >
        {t('speed_compare_open')}
      </button>
    </div>
  );
}
