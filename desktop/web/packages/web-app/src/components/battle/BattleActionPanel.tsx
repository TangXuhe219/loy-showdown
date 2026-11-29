// @theme-fixed: 战斗域固定视觉语言（血条/伤害描边字/天气与技能图标），不随应用主题；主题相关取色仍走 colors.*（ADR-274 §9.12）
/**
 * 对战行动面板（人人匹配 UI 集共用；ADR-053 AD-5 / §3.4）
 *
 * 参考端形态：`battle_feature/lib/src/ui/widgets/action_panel.dart`
 * - **固定 8 槽网格**：首行 4 技能槽 + 次行「聚能」+3 技能槽，空槽占位（`_maxSkillSlots = 7` + 聚能）
 * - 每格：属性色底图标 + 技能名 + **能耗角标**（星形）+ **克制角标**（▲/▼/●）+ **威力角标** + 禁用遮罩
 * - armed 共鸣提示条（三型三色 + 取消）
 * - **工具按钮行**：逃跑 / 背包 / 更换 / 聊天(占位) / 战报 / 横竖屏
 * 等待对手提交时技能区整体替换为 spinner + 文案（对齐 `_WaitingHint`）。
 *
 * Web 差异（保留，注册表 B 类）：换人走 `SwitchSheet` 弹层（参考端「更换」按钮亦开 sheet，
 * 故仅省略参考端的「技能」模式按钮）；技能点击为「选中 → 回合结束统一提交」两阶段（有意演进）。
 * ✅ 符合 L1-003、L1-010、L1-016、L2-011、L2-018、ADR-053
 */
import { useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Check, MessageSquare, Package, RotateCcw, ScrollText, Shuffle } from 'lucide-react';
import { colors, spacing, tint, typography, TypeIcon, borderRadius, useToast } from '@loyshowdown/shared-ui';
import { skillIconUrl, wishStrikeIconUrl, wishStrikeIconUrlPng, isWishStrikeSkillName } from '../../data/skillCatalog';

/** 面板技能条目（页面从 WsSkill / 合法技能选择归一而来） */
export interface PanelSkill {
  skill_id: string;
  name: string;
  type: string;
  power: number;
  category: string;
  cost: number;
  displayPower: number | null;
  /** 基准能耗（无覆写时 = cost）：能耗星颜色按 cost vs baseCost 高红/低绿/平白（真游戏口径） */
  baseCost?: number | null;
  /**
   * 本回合是否可负担（ADR-294 AD-4 / CORR-BATTLE-055）。
   * 由引擎 `usable`（有效总能耗 ≤ 剩余能量）下发；缺省 undefined = 旧数据 → 视为可用。
   * false ⇒ 灰显 + 可点：点击只弹「能量不足」，**不选中、不提交**。
   */
  usable?: boolean;
  /** 本回合槽位变形来源（复写/取念/借用；null = 未变形）——角标 + 切牌动效判定 */
  morphFrom?: string | null;
  /**
   * 技能效果文本（长按/右键「看效果」用，ADR-336 交互补齐）。
   * 缺省 = 目录里没查到 ⇒ 长按时只显示威力/能耗摘要，不显示空壳（不编造效果文本）。
   */
  description?: string | null;
  /** 冷却剩余回合（>0 = 灰显且点击只提示；引擎提交路径已硬拦截，UI 同口径呈现） */
  cooldownRemaining?: number;
  /**
   * 明/暗分支集合（ADR-371，引擎快照下发）：非空 ⇒ 点击先弹分支 sheet。
   * 覆盖固有选择技能**与特性授予**（如长久保存制法的聚能暗分支偷能）——
   * 唯一判据，禁止按技能名静态判定。
   */
  choices?: string[] | null;
  /** 明分支效果描述（快照下发；null = 用通用「明」文案） */
  lightDesc?: string | null;
  /** 暗分支效果描述（快照下发；null = 用通用「暗」文案） */
  darkDesc?: string | null;
}

export interface BattleActionPanelProps {
  /** 可用技能（含「聚能」则进次行固定槽） */
  skills: PanelSkill[];
  /** 本地选中技能（两阶段提交态） */
  selectedSkillId: string | null;
  onSelectSkill: (s: PanelSkill) => void;
  /** 技能详情（长按/右键） */
  onSkillDetail?: (s: PanelSkill) => void;
  /** 各技能克制倍率（key = skill_id；缺省 1） */
  effectiveness?: Record<string, number>;
  /** 是否我方行动（false → 等待对手 spinner 替换技能区） */
  isMyTurn: boolean;
  /** 交互总闸（断线锁定） */
  enabled: boolean;
  /** armed 共鸣提示条（三型三色；null = 未 armed） */
  armedNode?: React.ReactNode;
  /** 页面特有工具（换人待提交胶囊 / 共鸣 armed chip 等；渲染在工具行最左） */
  extraTools?: React.ReactNode;
  /** 聚能槽底座显示的能量「x/上限」（真游戏聚能卡 ★4/10；null = 不显示） */
  chargeEnergyText?: string | null;
  /** 工具行回调（null = 不渲染该按钮） */
  onSwitch?: () => void;
  onBackpack?: (() => void) | null;
  /** 投降（缺省不渲染该按钮 —— 本地 AI 对战无投降语义，对齐参考端 AI 页工具行） */
  onForfeit?: () => void;
  onBattleLog: () => void;
  onToggleLayout: () => void;
  isLandscape: boolean;
  /** 回合结束（统一提交）；缺省不渲染 —— 本地 AI 对局为「技能点击即行动」一段式（注册表 B 类） */
  onEndTurn?: () => void;
  /** 阵容未就绪 / 无法行动文案（缺省隐藏技能区） */
  unavailableText?: string;
}

/** 对战行动面板（8 槽 + 工具行） */
export default function BattleActionPanel({
  skills,
  selectedSkillId,
  onSelectSkill,
  onSkillDetail,
  effectiveness,
  isMyTurn,
  enabled,
  armedNode,
  extraTools,
  chargeEnergyText,
  onSwitch,
  onBackpack,
  onForfeit,
  onBattleLog,
  onToggleLayout,
  isLandscape,
  onEndTurn,
  unavailableText,
}: BattleActionPanelProps) {
  const { t } = useTranslation();
  // 固定 8 槽：首行 4 技能 + 次行「聚能」+ 3 技能（对齐 action_panel `_maxSkillSlots`）
  const charge = skills.find((s) => s.name === '聚能') ?? null;
  const others = skills.filter((s) => s.name !== '聚能');
  // **固定 8 槽**（首行 4 技能 + 次行「聚能」+3 技能）：两行各恒 4 格，缺位渲染空槽占位。
  // 修正（2026-09-21 用户指正）：此前用 slice 取「有则填」→ 技能不足 7 个时次行只剩 1 格、
  // 其余空槽整块消失，8 槽网格名存实亡。
  const row1 = [0, 1, 2, 3].map((i) => others[i] ?? null);
  const row2 = [charge, others[4] ?? null, others[5] ?? null, others[6] ?? null];
  const renderSlot = (s: PanelSkill | null, key: string, isCharge = false) =>
    s ? (
      <SkillCell
        key={key}
        s={s}
        selected={selectedSkillId === s.skill_id}
        enabled={enabled && isMyTurn}
        effectiveness={effectiveness?.[s.skill_id] ?? 1}
        onSelect={onSelectSkill}
        onDetail={onSkillDetail}
        chargeEnergyText={isCharge ? chargeEnergyText ?? null : null}
      />
    ) : (
      <div key={key} style={placeholderStyle} />
    );

  // ── 布局（ADR-053 AD-5 + 2026-09-21 用户指正）：横屏 = 左技能槽 / 右按钮组（真游戏底部形态）；
  //    竖屏 = 技能槽在上、按钮行在下（窄屏两列更省高度）。技能区与按钮组只写一份，按朝向换排布。 ──
  const skillArea = !isMyTurn && enabled ? (
    <div data-testid="battle_wait_opponent" style={{ display: 'flex', alignItems: 'center', justifyContent: 'center', gap: 8, padding: spacing.md, fontSize: 12, color: colors.textTertiary, flex: 1 }}>
      <span style={{ width: 14, height: 14, borderRadius: '50%', border: `2px solid ${colors.textTertiary}`, borderTopColor: 'transparent', display: 'inline-block', animation: 'bapSpin 0.8s linear infinite' }} />
      {t('online_battle_wait_opponent')}
      <style>{'@keyframes bapSpin{to{transform:rotate(360deg)}}'}</style>
    </div>
  ) : skills.length === 0 ? (
    <div data-testid="battle_no_skill" style={{ ...typography.bodySmall, color: colors.textTertiary, textAlign: 'center', padding: spacing.md }}>
      {unavailableText ?? t('online_battle_no_usable_skill')}
    </div>
  ) : (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
      <div style={{ display: 'flex', gap: 6, justifyContent: 'flex-start' }}>{row1.map((s, i) => renderSlot(s, `r1-${i}`))}</div>
      <div style={{ display: 'flex', gap: 6, justifyContent: 'flex-start' }}>{row2.map((s, i) => renderSlot(s, `r2-${i}`, s != null && s.name === '聚能'))}</div>
    </div>
  );

  const toolButtons = (
    <>
      {onForfeit && <UtilityBtn testId="battle_forfeit" label={t('online_battle_forfeit')} onClick={onForfeit} color={colors.error} />}
      {/* 背包（共鸣魔法）**常驻**（对齐真游戏主操作位）；未携带 → 禁用 + 提示 */}
      <UtilityBtn
        testId="battle_backpack"
        label={t('backpack_resonance')}
        onClick={onBackpack ?? (() => undefined)}
        color={colors.primary}
        disabled={!onBackpack}
        title={onBackpack ? undefined : t('battle_backpack_none')}
      />
      {onSwitch && <UtilityBtn testId="battle_switch" label={t('online_battle_switch')} onClick={onSwitch} color={colors.primary} disabled={!enabled} />}
      {/* 聊天占位（参考端 Tooltip「聊天功能暂未开放」；保留占位不实现） */}
      <UtilityBtn testId="battle_chat" label={t('battle_chat_label')} onClick={() => undefined} color={colors.textSecondary} title={t('battle_chat_unavailable')} />
      <UtilityBtn testId="battle_log" label={t('online_battle_full_log')} onClick={onBattleLog} color={colors.textSecondary} />
      <UtilityBtn testId="battle_toggle_layout" label={isLandscape ? t('ready_toggle_portrait') : t('ready_toggle_landscape')} onClick={onToggleLayout} color={colors.textSecondary} icon={<RotateCcw size={14} />} />
      {onEndTurn && (
        <button
          data-testid="battle_end_turn"
          onClick={onEndTurn}
          disabled={!enabled || !isMyTurn}
          style={{
            display: 'inline-flex',
            alignItems: 'center',
            justifyContent: 'center',
            gap: 6,
            padding: '8px 18px',
            borderRadius: borderRadius.round,
            border: 'none',
            background: colors.primary,
            color: '#FFFFFF',
            fontSize: 13,
            fontWeight: 700,
            cursor: enabled && isMyTurn ? 'pointer' : 'not-allowed',
            opacity: enabled && isMyTurn ? 1 : 0.5,
          }}
        >
          <Check size={16} />
          {t('online_battle_end_turn')}
        </button>
      )}
    </>
  );

  if (isLandscape) {
    return (
      <div data-testid="battle_action_panel" style={{ display: 'flex', gap: spacing.sm, alignItems: 'flex-end' }}>
        <div style={{ flex: 1, minWidth: 0, display: 'flex', flexDirection: 'column', gap: 6 }}>
          {armedNode}
          {skillArea}
        </div>
        <div data-testid="battle_utility_row" style={{ display: 'flex', flexWrap: 'wrap', gap: 6, justifyContent: 'flex-end', alignItems: 'center', maxWidth: 340, flexShrink: 0 }}>
          {extraTools}
          {toolButtons}
        </div>
      </div>
    );
  }

  return (
    <div data-testid="battle_action_panel" style={{ display: 'flex', flexDirection: 'column', gap: spacing.sm }}>
      {armedNode}
      {skillArea}
      <div data-testid="battle_utility_row" style={{ display: 'flex', flexWrap: 'wrap', gap: 6, justifyContent: 'flex-end' }}>
        {extraTools}
        {toolButtons}
      </div>
    </div>
  );
}
/** 空槽占位：与真卡同宽同高（80 宽；正方形卡面 80 + 托牌 ≈ 24） */
const placeholderStyle = {
  width: 80,
  flex: '0 0 auto',
  height: 104,
  borderRadius: borderRadius.r10,
  border: `1px dashed ${colors.border}`,
  background: colors.surfaceSecondary,
  boxSizing: 'border-box',
} as const;

/** 克制指示徽章（**1:1 对齐真游戏** · 2026-09-21 二次指正「还是不太对」：
 * 游戏徽章 = **彩色描边三角/圆 + 白色外圈**（两层描边，白圈让徽章在任何卡面上都跳出）。
 * 克制 = 绿**上**三角 / 平 = 白圆灰环 / 抵抗 = 红**下**三角；圆角三角由 strokeLinejoin=round 还原。 */
function EffBadge({ eff }: { eff: number }) {
  if (eff > 1) {
    return (
      <svg width="20" height="20" viewBox="0 0 20 20" aria-hidden>
        <path d="M10 2.6 L17.6 16.4 L2.4 16.4 Z" fill="#FDFDF4" stroke="#FFFFFF" strokeWidth="4.4" strokeLinejoin="round" />
        <path d="M10 2.6 L17.6 16.4 L2.4 16.4 Z" fill="none" stroke="#3DA639" strokeWidth="2.2" strokeLinejoin="round" />
      </svg>
    );
  }
  if (eff < 1) {
    return (
      <svg width="20" height="20" viewBox="0 0 20 20" aria-hidden>
        <path d="M10 17.4 L2.4 3.6 L17.6 3.6 Z" fill="#FDFDF4" stroke="#FFFFFF" strokeWidth="4.4" strokeLinejoin="round" />
        <path d="M10 17.4 L2.4 3.6 L17.6 3.6 Z" fill="none" stroke="#D3342C" strokeWidth="2.2" strokeLinejoin="round" />
      </svg>
    );
  }
  return (
    <svg width="20" height="20" viewBox="0 0 20 20" aria-hidden>
      <circle cx="10" cy="10" r="6.6" fill="#FFFFFF" stroke="#FFFFFF" strokeWidth="4" />
      <circle cx="10" cy="10" r="6.6" fill="#FFFFFF" stroke="#5A5A5A" strokeWidth="2.2" />
    </svg>
  );
}

/** 单个技能槽（**真游戏卡 1:1 比例**，2026-09-21 用户裁定 · 第五轮）：
 * 固定卡宽 96；上部 = **正方形卡面**（96×96，真技能图 cover 不裁剪——图源即方形）；
 * 卡面叠印：左上 ★能耗（超基准红/低于绿/平白）、右上克制圆标、**左下属性小图标**（白圈属性徽章，游戏位）；
 * 下部 = 白色托牌（技能名居中）；**伤害数字压在卡面/托牌交界右侧**（克制绿/平白/抵抗红 + 深描边）。
 * 聚能：JN_juneng 卡面 + 托牌右侧 ★能量/上限。 */

/** 清洗技能描述里的术语标记：`<desc_id=1033>传动</>` / `<term_uid=..>` / `<>`/`</>` → 纯文本。
 *  长按弹层是**速览**，不做术语可点击（点击在技能详情页），但绝不能把标记原样上屏
 *  （用户 2026-11-11：「为什么长按的技能详情会呈现传动这种文字的符号」）。 */
function stripTermMarkers(text: string): string {
  return text
    .replace(/<desc_id=\d+>/g, '')
    .replace(/<term_uid=\d+>/g, '')
    .replace(/<\/>/g, '')
    .replace(/<>/g, '')
    .trim();
}

function SkillCell({
  s,
  selected,
  enabled,
  effectiveness,
  onSelect,
  onDetail,
  chargeEnergyText,
}: {
  s: PanelSkill;
  selected: boolean;
  /** 交互总闸（非我方回合 / 断线 ⇒ false = 真正禁用） */
  enabled: boolean;
  effectiveness: number;
  onSelect: (s: PanelSkill) => void;
  onDetail?: (s: PanelSkill) => void;
  chargeEnergyText?: string | null;
}) {
  const { t } = useTranslation();
  const { toast } = useToast();
  // ADR-388 附：愿力冲击/愿力强化没有「名字→拼音」图标条目（种子表无愿力行），
  // 改走按系别的 18 张 `JN_yuanlichongji_{系别}`（webp → png 回退；桌面 raw exe 只有 png）。
  const iconCandidates = (() => {
    if (isWishStrikeSkillName(s.name)) {
      return [wishStrikeIconUrl(s.type), wishStrikeIconUrlPng(s.type)]
        .filter((x): x is string => Boolean(x));
    }
    const url = skillIconUrl(s.name);
    return url ? [url] : [];
  })();
  const [iconIdx, setIconIdx] = useState(0);
  useEffect(() => setIconIdx(0), [s.name, s.type]);
  const iconUrl = iconCandidates[iconIdx] ?? null;
  // ADR-294 AD-4 三态：可选 / 灰显可点（只提示，不生效）/ 禁用（非我方回合、断线）
  const affordable = s.usable !== false;
  // 冷却中（2026-11-11）：灰显 + 点击提示；引擎对提交已硬拦截，这里只做同口径呈现。
  const cooling = (s.cooldownRemaining ?? 0) > 0;
  const interactive = enabled;
  // 槽位变形（复写/取念/借用）：技能变化时播一次切牌动效（尊重减少动效偏好）
  const morphFrom = s.morphFrom ?? null;
  const [swapAnim, setSwapAnim] = useState(false);
  // 长按看效果（2026-11-10 用户口径：长按应能呈现技能效果）。
  // 触摸端没有右键 ⇒ 长按 450ms 弹效果；触发后必须吞掉紧随的 click，否则会误选技能。
  const [showEffect, setShowEffect] = useState(false);
  const longPressTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const longPressFired = useRef(false);
  const clearLongPress = (): void => {
    if (longPressTimer.current) {
      clearTimeout(longPressTimer.current);
      longPressTimer.current = null;
    }
  };
  const onPointerDown = (): void => {
    longPressFired.current = false;
    clearLongPress();
    longPressTimer.current = setTimeout(() => {
      longPressFired.current = true;
      setShowEffect(true);
    }, 450);
  };
  const onPointerUp = (): void => {
    clearLongPress();
    // 用户口径（2026-11-11）：松手即消失（游戏内手感=按住看、松手走）。
    if (longPressFired.current) {
      longPressFired.current = false;
      setShowEffect(false);
    }
  };
  useEffect(() => clearLongPress, []);
  // 长按弹层自动隐藏（用户 2026-11-11：「为什么长按的详情不能自动隐藏」）。
  // 6 秒后自动收；期间点别处也收（pointerdown 捕获阶段，避免被按钮自身 click 抢走）。
  useEffect(() => {
    if (!showEffect) return undefined;
    const timer = window.setTimeout(() => setShowEffect(false), 6000);
    const onDown = (e: PointerEvent): void => {
      const el = e.target as HTMLElement | null;
      if (el?.closest?.(`[data-testid="battle_skill_${s.skill_id}"]`)) return;
      setShowEffect(false);
    };
    document.addEventListener('pointerdown', onDown, true);
    return () => {
      window.clearTimeout(timer);
      document.removeEventListener('pointerdown', onDown, true);
    };
  }, [showEffect, s.skill_id]);
  useEffect(() => {
    if (!morphFrom) return;
    if (typeof window !== 'undefined' && window.matchMedia?.('(prefers-reduced-motion: reduce)').matches) {
      return;
    }
    setSwapAnim(true);
    const timer = window.setTimeout(() => setSwapAnim(false), 420);
    return () => window.clearTimeout(timer);
    // 依赖槽位实际技能名：每回合抽到不同技能 ⇒ 重新播一次
  }, [s.name, morphFrom]);
  const handleClick = () => {
    if (cooling) {
      toast(t('battle_skill_cooldown', { count: s.cooldownRemaining ?? 0 }));
      return;
    }
    if (!affordable) {
      // 只给反馈：不选中、不进入待提交（用户 2026-11-06 口径）
      toast(t('battle_energy_insufficient'));
      return;
    }
    onSelect(s);
  };
  const isAttack = s.category === 'physical' || s.category === 'magical';
  const eff = isAttack ? effectiveness : 1;
  const power = s.displayPower ?? s.power;
  const base = s.baseCost ?? s.cost;
  const costColor = s.cost > base ? '#FF5A5A' : s.cost < base ? '#3DDC68' : '#FFFFFF';
  const powerColor = eff > 1 ? '#3DDC68' : eff < 1 ? '#FF5A5A' : '#FFFFFF';
  /** 游戏式小底片（半透明深色圆角 chip）：能耗（卡面左上）/ 伤害（卡面右下）共用 */
  const chipStyle: React.CSSProperties = {
    position: 'absolute',
    display: 'inline-flex',
    alignItems: 'center',
    gap: 2,
    padding: '0 4px',
    borderRadius: borderRadius.r6,
    background: 'rgba(0,0,0,0.5)',
    fontVariantNumeric: 'tabular-nums',
  };
  return (
    <button
      data-testid={`battle_skill_${s.skill_id}`}
      data-affordable={affordable ? 'true' : 'false'}
      onClick={handleClick}
      onPointerDown={onPointerDown}
      onPointerUp={onPointerUp}
      onPointerLeave={clearLongPress}
      onPointerCancel={clearLongPress}
      onClickCapture={(e) => {
        // 长按已弹效果 ⇒ 吞掉这次 click（否则会顺手选中技能）
        if (longPressFired.current) {
          e.preventDefault();
          e.stopPropagation();
          longPressFired.current = false;
        }
      }}
      onContextMenu={(e) => {
        if (!onDetail) return;
        e.preventDefault();
        onDetail(s);
      }}
      // 只有「非我方回合 / 断线」才禁用；能耗不足仍可点（只提示，不生效）
      disabled={!interactive}
      title={!affordable ? t('battle_energy_insufficient') : undefined}
      style={{
        position: 'relative',
        width: 80,
        flex: '0 0 auto',
        display: 'flex',
        flexDirection: 'column',
        alignItems: 'stretch',
        padding: 0,
        background: 'transparent',
        border: 'none',
        cursor: interactive ? 'pointer' : 'not-allowed',
        opacity: !interactive ? 0.5 : affordable && !cooling ? 1 : 0.45,
        filter: interactive && (!affordable || cooling) ? 'grayscale(0.85)' : undefined,
        animation: swapAnim ? 'bapCardSwap 420ms ease-out' : undefined,
      }}
    >
      {/* ── 正方形卡面（80×80；方形图源 cover = 完整不裁剪） ── */}
      <span
        style={{
          position: 'relative',
          display: 'block',
          width: '100%',
          aspectRatio: '1 / 1',
          borderRadius: borderRadius.r10,
          overflow: 'hidden',
          background: 'linear-gradient(160deg, ' + tint(colors.primary, 14) + ' 0%, ' + tint(colors.primary, 4) + ' 100%)',
          border: selected ? '2px solid ' + colors.primary : '1px solid ' + colors.border,
          boxSizing: 'border-box',
        }}
      >
        {iconUrl ? (
          <img src={iconUrl} alt={s.name} onError={() => setIconIdx((i) => i + 1)} style={{ position: 'absolute', inset: 0, width: '100%', height: '100%', objectFit: 'cover' }} />
        ) : s.name === '聚能' ? (
          <span style={{ position: 'absolute', inset: 0, display: 'flex', alignItems: 'center', justifyContent: 'center', background: '#3A3A3A' }}>
            <span style={{ fontSize: 30, color: '#FFFFFF' }}>★</span>
          </span>
        ) : (
          <span style={{ position: 'absolute', inset: 0, display: 'flex', alignItems: 'center', justifyContent: 'center' }}>
            <TypeIcon type={s.type} size={26} />
          </span>
        )}
        {/* 能耗 ★N（卡面左上，**游戏式小底片**；数字色 cost>base 红 / <base 绿 / =白） */}
        {s.cost > 0 && (
          <span style={{ ...chipStyle, top: 2, left: 2 }}>
            <span style={{ color: '#FFD700', fontSize: 10 }}>★</span>
            <span style={{ color: costColor, fontSize: 10, fontWeight: 800 }}>{s.cost}</span>
          </span>
        )}
        {/* 伤害数字（卡面右下，**游戏式小底片**；克制绿 / 平白 / 抵抗红）——威力 0 不渲染 */}
        {isAttack && power > 0 && (
          <span data-testid={`battle_power_${s.skill_id}`} style={{ ...chipStyle, bottom: 2, right: 2 }}>
            <span style={{ color: powerColor, fontSize: 10, fontWeight: 800 }}>{power}</span>
          </span>
        )}
        {/* 聚能能量（卡面左下，小底片：金星 + 白字 x/上限 —— 对齐真游戏聚能卡） */}
        {s.name === '聚能' && chargeEnergyText && (
          <span style={{ ...chipStyle, bottom: 2, left: 2 }}>
            <span style={{ color: '#FFD700', fontSize: 10 }}>★</span>
            <span style={{ color: '#FFFFFF', fontSize: 10, fontWeight: 800 }}>{chargeEnergyText}</span>
          </span>
        )}
        {/* 能量不足遮罩标（ADR-294 AD-4）：灰显 + 可点，点击只提示不生效 */}
        {interactive && !affordable && (
          <span
            data-testid={`battle_skill_short_${s.skill_id}`}
            style={{ ...chipStyle, top: 2, right: 2, background: 'rgba(0,0,0,0.66)', color: '#FFFFFF', fontSize: 9, fontWeight: 800 }}
          >
            {t('battle_energy_short')}
          </span>
        )}
        {/* 槽位变形角标（ADR-294 AD-2）：显示的是抽到的技能，不是本体 */}
        {morphFrom && (
          <>
            <style>{'@keyframes bapCardSwap{0%{transform:rotateY(0deg) scale(1)}45%{transform:rotateY(90deg) scale(0.92)}100%{transform:rotateY(0deg) scale(1)}}'}</style>
            <span
              data-testid={`battle_skill_morph_${s.skill_id}`}
              style={{ ...chipStyle, bottom: 2, left: 2, background: 'rgba(56,189,248,0.82)', color: '#04222F', fontSize: 9, fontWeight: 800 }}
            >
              {t('battle_skill_morphed', { from: morphFrom })}
            </span>
          </>
        )}
        {/* 属性小图标（**卡面左下**，白圈徽章 —— 用户 2026-09-21 明确口径；聚能卡左下让给能量片，不渲染） */}
        {s.name !== '聚能' && !morphFrom && (
          <span
            style={{
              position: 'absolute',
              bottom: 2,
              left: 2,
              width: 18,
              height: 18,
              borderRadius: '50%',
              background: '#FFFFFF',
              border: '1px solid rgba(0,0,0,0.3)',
              display: 'inline-flex',
              alignItems: 'center',
              justifyContent: 'center',
            }}
          >
            <TypeIcon type={s.type} size={13} />
          </span>
        )}
        {/* 克制徽章（右上，SVG 1:1 双层描边） */}
        {isAttack && (
          <span
            data-testid={`battle_eff_${s.skill_id}`}
            title={`${eff}x`}
            style={{ position: 'absolute', top: 2, right: 2, display: 'inline-flex', filter: 'drop-shadow(0 1px 1px rgba(0,0,0,0.45))' }}
          >
            <EffBadge eff={eff} />
          </span>
        )}
      </span>

      {/* ── 白色托牌（技能名居中） ── */}
      <span
        style={{
          display: 'block',
          marginTop: 2,
          padding: '3px 4px',
          borderRadius: '4px 4px 10px 10px',
          background: colors.surface,
          boxShadow: selected ? '0 0 0 2px ' + colors.primary + '55' : '0 1px 3px rgba(0,0,0,0.18)',
          textAlign: 'center',
        }}
      >
        <span style={{ display: 'block', fontSize: 11, fontWeight: 700, color: colors.text, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
          {s.name}
        </span>
      </span>

      {/* 长按「看效果」弹层（ADR-336 交互补齐）：贴卡面上方，点击/再次长按关闭。
          没有目录描述时只给威力/能耗摘要——不编造效果文本（L1-019）。 */}
      {showEffect && (
        <div
          data-testid={`battle_skill_effect_${s.skill_id}`}
          onClick={(e) => {
            e.stopPropagation();
            setShowEffect(false);
          }}
          style={{
            position: 'absolute',
            bottom: '100%',
            left: 0,
            zIndex: 20,
            width: 190,
            marginBottom: 6,
            padding: '6px 8px',
            borderRadius: borderRadius.r10,
            background: 'rgba(24,24,24,0.96)',
            border: `1px solid ${colors.border}`,
            boxShadow: '0 6px 16px rgba(0,0,0,0.4)',
            color: '#FFFFFF',
            textAlign: 'left',
            fontSize: 11,
            lineHeight: 1.5,
            whiteSpace: 'normal',
            cursor: 'pointer',
          }}
        >
          <div style={{ fontWeight: 700, marginBottom: 2 }}>{s.name}</div>
          <div style={{ opacity: 0.75, fontSize: 10, marginBottom: 3 }}>
            {t('battle_skill_effect_meta', { power: s.displayPower ?? s.power, cost: s.cost })}
          </div>
          <div>{s.description ? stripTermMarkers(s.description) : t('battle_skill_effect_no_desc')}</div>
        </div>
      )}
    </button>
  );
}

/** 工具行按钮 */
function UtilityBtn({ testId, label, onClick, color, disabled, title, icon }: { testId: string; label: string; onClick: () => void; color: string; disabled?: boolean; title?: string; icon?: React.ReactNode }) {
  return (
    <button
      data-testid={testId}
      onClick={onClick}
      disabled={disabled}
      title={title}
      aria-label={label}
      style={{
        display: 'inline-flex',
        alignItems: 'center',
        gap: 4,
        padding: '6px 12px',
        borderRadius: borderRadius.md,
        border: `1px solid ${tint(color, 40)}`,
        background: colors.surface,
        color,
        fontSize: 12,
        fontWeight: 600,
        cursor: disabled ? 'not-allowed' : 'pointer',
        opacity: disabled ? 0.5 : 1,
      }}
    >
      {icon ?? (testId === 'battle_forfeit' ? <Shuffle size={14} /> : testId === 'battle_backpack' ? <Package size={14} /> : testId === 'battle_chat' ? <MessageSquare size={14} /> : testId === 'battle_log' ? <ScrollText size={14} /> : null)}
      {label}
    </button>
  );
}
