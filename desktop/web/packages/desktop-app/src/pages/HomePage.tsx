/**
 * HomePage 桌面端首页仪表盘（W1 批A A9，2026-09-08 对齐 Flutter showdown_hub_page）
 *
 * 内容（2026-09-18 入口精简后结构）：
 * - 品牌 hero + 数据规模统计（精灵家族数 / 技能数，异步加载 catalogs）
 * - 对战入口卡：左右互搏 / 对局记录（快速直达）
 * - 对战面板 HomeBattlePanel（W4）：模式选择 + 开始匹配 + 当前出战阵容（唯一出战区，
 *   吸收原 A9 独立阵容卡；自定义房间模式由内嵌 CustomRoomPanel 接管）
 * - 战斗助手入口卡（I3 → /assistant/onboarding 引导页）
 *
 * 2026-09-18 入口精简（用户裁决）：桌面壳层侧边栏已常驻提供「工具」（/pets /skills /calculator
 * /type-chart /data 等）、「队伍」、「消息」（带未读徽标）、「设置」，首页原「快捷入口 6 卡」
 * 「消息中心卡」「数据与在线能力说明卡（含跳设置按钮）」属纯重复，已移除；「AI 对战」卡与下方
 * 对战面板的模式下拉重复，亦移除——AI 对战只从该下拉框进入。故本页不再消费 authStore /
 * messageStore / teamStore（出战队伍统一由 HomeBattlePanel 自持）。
 *
 * 2026-09-18 令牌收敛（试点）：图标由 emoji 换为 lucide（36×36 primarySoft 图标块，范式对齐
 * web-app HomePage）；圆角/间距取 shared-ui tokens；描述统一 2 行省略（ui.md §3.4 同行卡片等高）。
 * 2026-09-18 深改（二轮）：卡片标题/描述/标签字号改引 typography 令牌（titleMedium / bodySmall /
 * labelLarge，须 shared-ui tokens.ts v1.6 补齐档位）；hero 统计胶囊内边距取 spacing。
 * 遗留字面量（体系缺口，待 tokens.json 升版）：图标块 36 与图标 20、ChevronRight size 16——
 * 令牌体系暂无对应尺寸档，见 shared-ui tokens.ts 头部说明。
 *
 * ✅ 符合 L1-003（UI 仅渲染，统计由 state 驱动）、L1-007/008（样式取 shared-ui tokens）
 * ✅ 符合 UI 规范（令牌消费 / 设计模式归化 / 3 色约束 / 跨端对齐） */
import { useEffect, useState } from 'react';
import type { CSSProperties } from 'react';
import { useNavigate } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import { ScrollText, Brain, ChevronRight } from 'lucide-react';
import type { LucideIcon } from 'lucide-react';
import { colors, spacing, borderRadius, typography, HarmonyCard } from '@loyshowdown/shared-ui';
import { loadPetCatalog } from '@web/data/petCatalog';
import { loadSkillCatalog } from '@web/data/skillCatalog';
import { useAuthStore } from '@web/stores/authStore';
import { readEntitlement } from '../lib/entitlementCompat';
// W4（在线对战域，相位2，2026-09-08）：首页匹配入口组（模式三选/开始匹配/登录门/内嵌自建房间面板，
// 对齐 Flutter showdown_hub_page _BattlePanel；实现移植自 web HomePage BattlePanel，见组件头注释）
import HomeBattlePanel from '../components/HomeBattlePanel';

/** 对战入口（A9 对齐 showdown_hub_page：左右互搏/对局记录；文案复用 @web/i18n 既有键
 *  2026-09-18 入口精简：AI 对战卡移除（与对战面板模式下拉重复，只从下拉框进入）
 *  2026-11-05（ADR-283）：左右互搏同样并入对战面板下拉（66 组玩法），本行仅保留对局记录） */
const BATTLE_ENTRIES: Array<{ path: string; labelKey: string; descKey: string; Icon: LucideIcon }> = [
  { path: '/battles', labelKey: 'battle_list_title', descKey: 'win_home_battle_records_desc', Icon: ScrollText },
];

/** 图标块（对齐 web-app HomePage 工具行：36×36 primarySoft 圆角块 + 20px 线性图标） */
function IconBlock({ Icon }: { Icon: LucideIcon }) {
  return (
    <span
      style={{
        width: 36,
        height: 36,
        borderRadius: borderRadius.lg,
        background: colors.primarySoft,
        color: colors.primary,
        display: 'inline-flex',
        alignItems: 'center',
        justifyContent: 'center',
        flexShrink: 0,
      }}
    >
      <Icon size={20} />
    </span>
  );
}

/** 描述文本（ui.md §3.4 同行卡片等高：最多 2 行 + 省略号，防长文案撑破卡高） */
const DESC_CLAMP: CSSProperties = {
  display: '-webkit-box',
  WebkitLineClamp: 2,
  WebkitBoxOrient: 'vertical',
  overflow: 'hidden',
};

export default function HomePage() {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const account = useAuthStore((s) => s.account);
  const [stats, setStats] = useState<{ families: number; skills: number } | null>(null);
  // 2026-10-18 Beta 入口门禁（用户口径：门禁放入口，不在功能内部做开关）：
  // null=检查中 / true=可进入助手引导 / false=去 /beta 申请或查看状态。
  const [capabilityAllowed, setBetaAllowed] = useState<boolean | null>(null);

  useEffect(() => {
    if (!account) {
      setBetaAllowed(false);
      return;
    }
    let alive = true;
    void readEntitlement()
      .then((ent) => {
        if (alive) setBetaAllowed(ent.allowed === true);
      })
      .catch(() => {
        // 资格接口失败 → 按未通过处理，去申请页（入口门禁不让异常状态进入 Beta 面）。
        if (alive) setBetaAllowed(false);
      });
    return () => {
      alive = false;
    };
  }, [account]);

  // 加载数据规模（异步，失败静默不阻塞页面）
  useEffect(() => {
    let cancelled = false;
    Promise.all([loadPetCatalog(), loadSkillCatalog()])
      .then(([families, skills]) => {
        if (!cancelled) setStats({ families: families.length, skills: skills.length });
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, []);

  // 宽度统一由壳层 ResponsiveLayout 限宽（1120 居中），本页不再二次 maxWidth/margin
  return (
    <div style={{ padding: spacing.xl }}>
      {/* Hero */}
      <div style={{ marginBottom: spacing.xxl }}>
        <h1 style={{ ...typography.h1, color: colors.text, marginBottom: spacing.sm }}>
          {t('app_name')}
        </h1>
        <p style={{ ...typography.body, color: colors.textSecondary, marginBottom: spacing.md }}>
          {t('win_home_hero_subtitle')}
        </p>
        {stats && (
          <span
            style={{
              display: 'inline-block',
              padding: `${spacing.xs}px ${spacing.md}px`,
              borderRadius: borderRadius.pill,
              background: colors.primarySoft,
              color: colors.primary,
              ...typography.labelLarge,
            }}
          >
            {t('win_home_hero_stats', { families: stats.families, skills: stats.skills })}
          </span>
        )}
      </div>

      {/* 对战入口（A9：对齐 showdown_hub_page 战斗核心入口） */}
      <div style={{ ...typography.h3, color: colors.text, marginBottom: spacing.md }}>{t('win_home_battle_section')}</div>
      <div
        style={{
          display: 'grid',
          gridTemplateColumns: 'repeat(auto-fill, minmax(240px, 1fr))',
          gap: spacing.md,
          marginBottom: spacing.xxl,
        }}
      >
        {BATTLE_ENTRIES.map((entry) => (
          <HarmonyCard
            key={entry.path}
            onClick={() => navigate(entry.path)}
            style={{ cursor: 'pointer' }}
          >
            <div style={{ display: 'flex', flexDirection: 'column', gap: spacing.sm }}>
              <IconBlock Icon={entry.Icon} />
              <span style={{ ...typography.titleMedium, color: colors.text }}>{t(entry.labelKey)}</span>
              <span style={{ ...DESC_CLAMP, ...typography.bodySmall, color: colors.textSecondary }}>{t(entry.descKey)}</span>
            </div>
          </HarmonyCard>
        ))}
      </div>

      {/* ── W10 I1：原 A9 独立「当前出战阵容」卡已移除（双阵容区合并）──
          出战阵容唯一区收敛进下方 HomeBattlePanel（模式选择+开始匹配+出战槽位），
          对齐 showdown_hub_page 单一 _SelectedTeamSection 结构（面板即出战区主体）；
          2026-09-18 入口精简后本页不再自持队伍态（原为 AI 对战入口卡 ?teamId= 透传用） */}

      {/* ── W4 匹配入口组（相位2，2026-09-08）：模式选择 + 开始匹配 + 自建房间内嵌面板 ──
          与上方 A9 入口卡互补：卡片直达左右互搏/对局记录，此处为完整对战面板
          （AI 对战 / 在线匹配 66 单打 + 登录门 + 自建房间 Hub 内浮窗语义；离线时 API 走错误分支） */}
      <div style={{ ...typography.h3, color: colors.text, marginBottom: spacing.md }}>{t('home_battle_panel')}</div>
      <div style={{ marginBottom: spacing.xxl }}>
        <HomeBattlePanel />
      </div>

      {/* ── W10 I3：战斗助手入口卡（对齐 showdown_hub_page _BattleAssistantCard）──
          助手卡对齐 _BattleAssistantCard（标题/副标题/右侧图标）；
          点击 → /assistant/onboarding 引导页（2026-09-16 入口改口：原来经 /assistant 桌面工具条页，
          该页已移除；引导页负责确认目标进程 / 热键 / 显示悬浮球，之后由悬浮球一键跟局）。
          2026-10-18 Beta：入口门禁——仅 entitlement 通过进入引导页；其余去 /beta 申请/查看状态。
          不在采集/军师等功能内部做开关（用户口径：功能门禁容易出问题，门禁放入口）。 */}
      <HarmonyCard
        onClick={() => navigate(capabilityAllowed === true ? '/assistant/onboarding' : '/beta')}
        style={{ cursor: 'pointer' }}
      >
        <div style={{ display: 'flex', alignItems: 'center', gap: spacing.md }}>
          <IconBlock Icon={Brain} />
          <div style={{ display: 'flex', flexDirection: 'column', gap: spacing.xs, minWidth: 0 }}>
            <span style={{ ...typography.titleMedium, color: colors.text }}>{t('battle_assistant_title')}</span>
            <span style={{ ...DESC_CLAMP, ...typography.bodySmall, color: colors.textSecondary }}>{t('win_home_assistant_desc')}</span>
            <span style={{ ...typography.caption, color: colors.warning, fontWeight: 600 }}>
              {capabilityAllowed === false
                ? '封闭内测 · 需先申请/通过内测资格'
                : capabilityAllowed === null
                  ? '正在检查内测资格…'
                  : t('win_home_assistant_launch_order_hint')}
            </span>
          </div>
          <ChevronRight size={16} style={{ marginLeft: 'auto', color: colors.textTertiary, flexShrink: 0 }} />
        </div>
      </HarmonyCard>
    </div>
  );
}
