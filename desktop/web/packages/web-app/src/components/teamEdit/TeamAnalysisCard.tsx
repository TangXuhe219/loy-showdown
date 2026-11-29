/**
 * 阵容分析卡（对齐 Flutter TeamWeaknessCoverage 六板 · 网页版）
 *
 * 展示队伍属性面综合分析：
 * - 攻向分布：物理 / 魔法 / 双修
 * - 弱点：被克制的属性（按精灵数降序，橙色）
 * - 易被克制：超过阈值而被克制的致命属性（橙色强调）
 * - 抵抗面：抵抗的属性（按受益精灵数降序，绿色）
 * - 打击面：18 属性三态（克制 / 覆盖 / 未覆盖）
 *
 * 点击轻提示（ADR-312）：抵抗面 chip（攻击属性）→「抵抗该系别的属性」；打击面 18 系
 * chip（防守属性，含未覆盖项）→「克制该系别的属性」。反查为单属性口径纯函数
 * （teamAnalysis.attackResistedBy / defenseCounteredBy），提示走 shared-ui toast。
 *
 * 计算委托 core/teamAnalysis（纯函数），本组件仅渲染（L1-003）。
 *
 * 合规：符合 L1-003（UI 仅渲染）、L2-005（const 优先）。
 */
import { colors, spacing, tint, HarmonyCard, TypeIcon, getTypeName, useToast, borderRadius } from '@loyshowdown/shared-ui';
import { useTranslation } from 'react-i18next';
import type { TypeChart } from '../../data/typeChartCatalog';
import {
  ALL_TYPES,
  attackDirectionCounts,
  attackResistedBy,
  defenseCounteredBy,
  teamCoverage,
  teamResistanceCounts,
  teamWeaknessCounts,
} from '../../core/teamAnalysis';
import type { TeamPositionSummary } from '../../core/petPosition';
import { ThreatCrossSection } from './ThreatCrossSection';

/**
 * 属性名统一经 shared-ui `getTypeName` 取词（L1-007 单一真相源 → `type_name_*` 词表）。
 * 历史 `TYPE_LABEL_KEY` / `typeLabelText`（走 team_analysis_type_* 旧词表）已删除：
 * 该词表含过时键 psychic/rock/steel/fairy、缺 light/cute/machine/phantom，
 * 缺失时回退英文枚举 → 中英混杂（本次修复）。
 */

/** 精灵定位标签 key（对齐 core/petPosition PET_POSITION_LABELS 中文值；供 TeamEditPage 取词 toast） */
export const POSITION_LABEL_KEY: Record<string, string> = {
  starter: 'team_analysis_pos_starter',
  carry: 'team_analysis_pos_carry',
  interceptor: 'team_analysis_pos_interceptor',
  transit: 'team_analysis_pos_transit',
  support: 'team_analysis_pos_support',
};

/** 队伍角色标签 key（对齐 TEAM_ROLE_LABELS：联攻/联防；供 TeamEditPage 取词 toast） */
export const ROLE_LABEL_KEY: Record<string, string> = {
  jointOffense: 'team_analysis_role_joint_offense',
  jointDefense: 'team_analysis_role_joint_defense',
};

/** 扩展标签 key（对齐 EXTENSION_TAG_LABELS：控场/收割/慢强化手/撒钉/赖场/捕获/打断） */
export const EXT_LABEL_KEY: Record<string, string> = {
  control: 'team_analysis_ext_control',
  sweeper: 'team_analysis_ext_sweeper',
  slowSetup: 'team_analysis_ext_slow_setup',
  spiker: 'team_analysis_ext_spiker',
  staller: 'team_analysis_ext_staller',
  trapper: 'team_analysis_ext_trapper',
  interrupter: 'team_analysis_ext_interrupter',
};

/** 倾泻（清印记）专属标签 key（供本文件/TeamEditPage 共用） */
export const MARK_CLEAR_LABEL_KEY = 'team_analysis_mark_clear';

/** 定位/角色/扩展点击查看的规则说明 key（文案与旧 POSITION_RULES 一一对应；供本文件/TeamEditPage 共用） */
export const RULE_KEY: Record<string, string> = {
  starter: 'team_analysis_rule_starter',
  carry: 'team_analysis_rule_carry',
  interceptor: 'team_analysis_rule_interceptor',
  transit: 'team_analysis_rule_transit',
  support: 'team_analysis_rule_support',
  jointOffense: 'team_analysis_rule_joint_offense',
  jointDefense: 'team_analysis_rule_joint_defense',
  clear: 'team_analysis_rule_clear',
  control: 'team_analysis_rule_control',
  sweeper: 'team_analysis_rule_sweeper',
  slowSetup: 'team_analysis_rule_slow_setup',
  spiker: 'team_analysis_rule_spiker',
  staller: 'team_analysis_rule_staller',
  trapper: 'team_analysis_rule_trapper',
  interrupter: 'team_analysis_rule_interrupter',
};

/** 无说明兜底文案 key（对齐 TeamEditPage「暂无说明」） */
const NO_RULE_KEY = 'team_edit_no_rule_desc';

/** 成员分析输入（父页从槽位组装） */
export interface AnalysisMember {
  name: string;
  types: string[];
  skillCategories: string[];
  skillTypes: string[];
}

/** 阵容分析中…props */
export interface TeamAnalysisCardProps {
  chart: TypeChart;
  members: AnalysisMember[];
  /** 精灵定位聚合（父页从 petPosition 分析引擎计算；缺省不展示定位板块） */
  positions?: TeamPositionSummary;
}

/** 阵容分析中…*/
export function TeamAnalysisCard({ chart, members, positions }: TeamAnalysisCardProps) {
  const { t } = useTranslation();
  const { toast } = useToast();

  /**
   * 系别反查轻提示文案（ADR-312）：`克制火的属性：水、地面` / `抵抗火的属性：水、地面、龙`。
   * 属性名经 `getTypeName`（L1-007 单一真相源）；反查为空时回退「无」。
   */
  const typeHint = (kindKey: string, type: string, list: string[]) =>
    t(kindKey, {
      type: getTypeName(t, type),
      types: list.length > 0
        ? list.map((item) => getTypeName(t, item)).join(t('team_analysis_hint_sep'))
        : t('team_analysis_hint_none'),
    });

  if (members.length === 0) {
    return (
      <HarmonyCard style={{ marginBottom: spacing.md }}>
        <div style={{ padding: spacing.lg, textAlign: 'center', fontSize: 13, color: colors.textTertiary }}>
          {t('team_analysis_empty')}
        </div>
      </HarmonyCard>
    );
  }

  const weakness = teamWeaknessCounts(chart, members);
  const resistance = teamResistanceCounts(chart, members);
  const coverage = teamCoverage(chart, members.flatMap((m) => m.skillTypes));
  const attack = attackDirectionCounts(members);

  // 排序（count 降序，稳定）
  const weaknessSorted = Object.entries(weakness).sort((a, b) => b[1] - a[1]);
  const resistanceSorted = Object.entries(resistance).sort((a, b) => b[1] - a[1]);
  // 易被克制：count 阈值（<4 只时全员
  const fatalThreshold = members.length < 4 ? members.length : 4;
  const fatal = weaknessSorted.filter(([, c]) => c >= fatalThreshold);

  const attackParts: string[] = [];
  if (attack.physical > 0) attackParts.push(`${t('team_analysis_dir_physical')} ${attack.physical}`);
  if (attack.magical > 0) attackParts.push(`${t('team_analysis_dir_magical')} ${attack.magical}`);
  if (attack.mixed > 0) attackParts.push(`${t('team_analysis_dir_mixed')} ${attack.mixed}`);

  return (
    <HarmonyCard style={{ marginBottom: spacing.md }}>
      <div data-testid="team_analysis" style={{ padding: 0 }}>
        {/* 标题：阵容分析 + 人数 */}
        <div style={{ display: 'flex', alignItems: 'baseline', gap: 6, marginBottom: spacing.md }}>
          <span style={{ fontSize: 16, fontWeight: 700, color: colors.text }}>{t('team_analysis_title')}</span>
          <span style={{ fontSize: 12, color: colors.textTertiary }}>{t('team_analysis_member_count_format', { count: members.length })}</span>
        </div>

        {/* 精灵定位（主定位/联攻联防/倾泻/扩展） */}
        {positions && (
          <PositionSection positions={positions} />
        )}

        {/* 攻向分布 */}
        <Section title={t('team_analysis_attack_distribution')}>
          {attackParts.length === 0 ? (
            <Hint text={t('team_analysis_no_attack')} />
          ) : (
            <span style={{ fontSize: 12, color: colors.text }}>{attackParts.join(' · ')}</span>
          )}
        </Section>

        {/* 弱点 */}
        <Section title={t('team_analysis_weakness')} titleColor={colors.warning}>
          {weaknessSorted.length === 0 ? (
            <Hint text={t('team_analysis_no_weakness')} />
          ) : (
            <Chips>
              {weaknessSorted.map(([type, count]) => (
                <TypeCountTag key={type} type={type} count={count} color={colors.warning} alpha={0.1} />
              ))}
            </Chips>
          )}
        </Section>

        {/* 易被克制 */}
        {fatal.length > 0 && (
          <Section title={t('team_analysis_fatal')} titleColor={colors.warning}>
            <Chips>
              {fatal.map(([type, count]) => (
                <TypeCountTag key={type} type={type} count={count} color={colors.warning} alpha={0.2} />
              ))}
            </Chips>
            {/* 弱点 × 热门威胁交叉（ADR-060 AD-10：易被克制 → 热门精灵小头像 + 针对面） */}
            <ThreatCrossSection chart={chart} members={members} />
          </Section>
        )}

        {/* 抵抗面*/}
        <Section title={t('team_analysis_resistance')} titleColor={colors.success}>
          {resistanceSorted.length === 0 ? (
            <Hint text={t('team_analysis_no_resistance')} />
          ) : (
            <Chips>
              {resistanceSorted.map(([type, count]) => (
                <TypeCountTag
                  key={type}
                  type={type}
                  count={count}
                  color={colors.success}
                  alpha={0.1}
                  /* ADR-312 D2：抵抗面 chip = 攻击属性 → 提示「抵抗该系别的属性」（谁防它是 0.5x） */
                  onClick={() => toast(typeHint('team_analysis_hint_resisted_by', type, attackResistedBy(chart, type)))}
                />
              ))}
            </Chips>
          )}
        </Section>

        {/* 打击面*/}
        <Section title={t('team_analysis_coverage')} trailing={t('team_analysis_coverage_summary', { covered: coverage.covered.size, super: coverage.superEffective.size })}>
          <Chips>
            {ALL_TYPES.map((type) => {
              const isSuper = coverage.superEffective.has(type);
              const isCovered = coverage.covered.has(type);
              const shown = isSuper || isCovered;
              /* ADR-312 D1/D2：18 系全部可点（含未覆盖项）；chip = 防守属性 →
                 提示「克制该系别的属性」（谁打它是 2x） */
              const showCounterHint = () =>
                toast(typeHint('team_analysis_hint_countered_by', type, defenseCounteredBy(chart, type)));
              return (
                <span
                  key={type}
                  data-testid="coverage_item"
                  role="button"
                  tabIndex={0}
                  onClick={showCounterHint}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter' || e.key === ' ') {
                      e.preventDefault();
                      showCounterHint();
                    }
                  }}
                  style={{
                    display: 'inline-flex',
                    alignItems: 'center',
                    gap: 4,
                    padding: '3px 6px',
                    borderRadius: borderRadius.r6,
                    background: isSuper ? tint(colors.success, 18) : isCovered ? tint(colors.success, 8) : 'transparent',
                    border: isSuper ? `1px solid ${tint(colors.success, 50)}` : 'none',
                    opacity: shown ? 1 : 0.35,
                    fontSize: 12,
                    color: shown ? colors.text : colors.textTertiary,
                    fontWeight: isSuper ? 600 : 400,
                    cursor: 'pointer',
                  }}
                >
                  <TypeIcon type={type} size={16} />
                  <span>{getTypeName(t, type)}</span>
                </span>
              );
            })}
          </Chips>
        </Section>
      </div>
    </HarmonyCard>
  );
}

/** 小节容器（标签+ 右侧统计 + 内容*/
function Section({ title, titleColor, trailing, children }: { title: string; titleColor?: string; trailing?: string; children: React.ReactNode }) {
  return (
    <div style={{ marginBottom: spacing.md }}>
      <div style={{ display: 'flex', alignItems: 'baseline', gap: 6, marginBottom: 4 }}>
        <span style={{ fontSize: 14, fontWeight: 500, color: titleColor ?? colors.text }}>{title}</span>
        {trailing && <span style={{ fontSize: 12, color: colors.textTertiary }}>{trailing}</span>}
      </div>
      {children}
    </div>
  );
}

function Hint({ text }: { text: string }) {
  return <span style={{ fontSize: 12, color: colors.textTertiary }}>{text}</span>;
}

function Chips({ children, style }: { children: React.ReactNode; style?: React.CSSProperties }) {
  return <div style={{ display: 'flex', flexWrap: 'wrap', gap: 4, ...style }}>{children}</div>;
}

/** 属性计数标签（图标 + 中文名 + 计数）——局部组件，与已废弃的 shared-ui `TypeChip` 无关联。
 *  传 [onClick] 时具备按钮语义（Enter / Space 同点击，ADR-312 抵抗面点击轻提示）。 */
function TypeCountTag({ type, count, color, alpha, onClick }: { type: string; count?: number; color: string; alpha: number; onClick?: () => void }) {
  const { t } = useTranslation();
  return (
    <span
      role={onClick ? 'button' : undefined}
      tabIndex={onClick ? 0 : undefined}
      onClick={onClick}
      onKeyDown={onClick
        ? (e) => {
            if (e.key === 'Enter' || e.key === ' ') {
              e.preventDefault();
              onClick();
            }
          }
        : undefined}
      style={{
        display: 'inline-flex',
        alignItems: 'center',
        gap: 4,
        padding: '3px 6px',
        borderRadius: borderRadius.r6,
        background: `${color}${Math.round(alpha * 255).toString(16).padStart(2, '0')}`,
        fontSize: 12,
        color: colors.text,
        cursor: onClick ? 'pointer' : undefined,
      }}
    >
      <TypeIcon type={type} size={16} />
      <span>{getTypeName(t, type)}</span>
      {count != null && count > 1 && (
        <span style={{ fontSize: 11, fontWeight: 500, color }}>×{count}</span>
      )}
    </span>
  );
}

// ──────────────────────────────────────────────
// 精灵定位板块（对齐 Flutter TeamWeaknessCoverage._buildPositionSection）

/** 定位标签 chip（可点击查看规则说明） */
function PositionTagChip({ label, rule, count, tint }: { label: string; rule?: string; count?: number; tint?: string }) {
  const { t, toast } = (() => { const { t } = useTranslation(); return { t, toast: useToast().toast }; })();
  const hint = rule ?? t(NO_RULE_KEY);
  return (
    <span
      role="button"
      tabIndex={0}
      onClick={() => toast(`${label}：${hint}`)}
      onKeyDown={(e) => {
        if (e.key === 'Enter' || e.key === ' ') {
          e.preventDefault();
          toast(`${label}：${hint}`);
        }
      }}
      style={{
        display: 'inline-flex',
        alignItems: 'center',
        gap: 4,
        padding: '3px 8px',
        borderRadius: borderRadius.round,
        fontSize: 12,
        cursor: 'pointer',
        background: tint ? `${tint}1a` : `${colors.primary}14`,
        color: tint ?? colors.primary,
        fontWeight: 600,
      }}
    >
      {label}
      {count != null && count > 1 && <span style={{ fontSize: 11, opacity: 0.8 }}>×{count}</span>}
    </span>
  );
}

/** 精灵定位板块（主定位/联攻联防/倾泻/扩展标签） */
function PositionSection({ positions }: { positions: TeamPositionSummary }) {
  const { t } = useTranslation();
  const { toast } = useToast();

  /** 翻译定位/角色/扩展标签文本（key 缺失回退原 code） */
  const textOf = (m: Record<string, string>, code: string) => {
    const key = m[code];
    return key ? t(key) : code;
  };

  // 主定位：count 降序
  const posEntries = Object.entries(positions.positionCounts)
    .filter(([, c]) => c > 0)
    .sort((a, b) => b[1] - a[1]);
  const roleEntries = Object.entries(positions.teamRoleCounts)
    .filter(([, c]) => c > 0)
    .sort((a, b) => b[1] - a[1]);
  const extEntries = Object.entries(positions.extensionCounts)
    .filter(([, c]) => c > 0)
    .sort((a, b) => b[1] - a[1]);

  const rows: React.ReactNode[] = [];
  if (posEntries.length > 0) {
    rows.push(
      <Chips key="pos">
        {posEntries.map(([k, c]) => (
          <PositionTagChip
            key={k}
            label={textOf(POSITION_LABEL_KEY, k)}
            rule={RULE_KEY[k] ? t(RULE_KEY[k]) : undefined}
            count={c}
          />
        ))}
      </Chips>,
    );
  }
  if (roleEntries.length > 0) {
    rows.push(
      <Chips key="role" style={{ marginTop: 4 }}>
        {roleEntries.map(([k, c]) => (
          <PositionTagChip
            key={k}
            label={textOf(ROLE_LABEL_KEY, k)}
            rule={RULE_KEY[k] ? t(RULE_KEY[k]) : undefined}
            count={c}
            tint={colors.success}
          />
        ))}
      </Chips>,
    );
  }
  if (positions.markClearCount > 0) {
    rows.push(
      <Chips key="clear" style={{ marginTop: 4 }}>
        <PositionTagChip label={t(MARK_CLEAR_LABEL_KEY)} rule={t(RULE_KEY.clear)} count={positions.markClearCount} tint={colors.warning} />
      </Chips>,
    );
  }
  if (extEntries.length > 0) {
    rows.push(
      <Chips key="ext" style={{ marginTop: 4 }}>
        {extEntries.map(([k, c]) => (
          <span
            key={k}
            role="button"
            tabIndex={0}
            onClick={() => {
              const lbl = textOf(EXT_LABEL_KEY, k);
              const rule = RULE_KEY[k] ? t(RULE_KEY[k]) : t(NO_RULE_KEY);
              toast(`${lbl}：${rule}`);
            }}
            style={{ fontSize: 11, color: colors.textSecondary, cursor: 'pointer', background: colors.surfaceSecondary, padding: '2px 6px', borderRadius: borderRadius.sm }}
          >
            {textOf(EXT_LABEL_KEY, k)}
            {c > 1 ? ` ×${c}` : ''}
          </span>
        ))}
      </Chips>,
    );
  }

  return (
    <Section title={t('team_analysis_position_section')}>
      {rows.length === 0 ? <Hint text={t('team_analysis_no_position')} /> : <div>{rows}</div>}
    </Section>
  );
}
