/**
 * 战斗精灵详情面板（B6 · 对齐 Flutter battle_feature battle_info_panel.dart + sections/）。
 *
 * 分区（数据允许时渲染）：
 * 1. 血脉徽标（会话BF P3：bloodlineType 可选，己方投影从 myReadyPets 带入；敌方防泄露不构造，
 *    对齐 pet_profile_section.dart:101-102 档案行 BloodlineBadge）
 * 2. 状态概览（status_effects + stat_buffs chips，对齐 Flutter _buildStatusSummary）
 * 3. 六维（会话BF P3：stats 可选六维实际值三列网格，对齐 six_stats_section.dart +
 *    battle_page.dart:598-611；运行时 WsPet 四维+hp/speed 已下发，复用 pet_detail_stat_* 键）
 * 4. 速度对比（SpeedCompareSection：双方场上速度 + 灰色对比条；Web 数据无种族值/IV，
 *    用双方实际速度对比——Flutter 为理论范围+上回合校准，属数据可得性简化，差距已记录）
 * 5. 弱点抵抗（WeaknessSection：18 系攻击属性对防守方的克制倍率，typeChartCatalog.defenseView）
 * 6. 特性（TraitSection：图标 + 特性名 + 描述，描述/图标由调用方按名字查库注入，图标缺失首字兜底）
 * 7. 技能列表（SkillListSection：名/属性/类别/威力/耗能；点击展开详情）
 * 8. 技能详情（SkillDetailSection：属性 pill + 类别 + 威力 + 描述）
 *
 * 入口：OnlineBattlePage 精灵卡点击 / TeamStatusSheet 行点击 / SelfCombatPage 详情区。
 */
import { useEffect, useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { colors, spacing, tint, TraitIcon, TypeIcon, battleState, borderRadius } from '@loyshowdown/shared-ui';
import { loadTypeChart, defenseView, type TypeChart } from '../../data/typeChartCatalog';
import { TYPE_LABELS, labelOf } from '../../pages/battleView';
import { BloodlineBadge } from './BloodlineBadge';

/** 六维实际值（运行时 WsPet 七字段或 readyPetSynthesis.ReadyPetStats 投影） */
export interface InfoPanelStats {
  hp: number;
  attack: number;
  magicAttack: number;
  defense: number;
  magicDefense: number;
  speed: number;
}

/** 精灵详情数据（WsPet / BattlePetView 的最小公共投影） */
export interface InfoPanelPet {
  id: string;
  name: string;
  types: string[];
  hp: number;
  maxHp: number;
  energy: number;
  energyCap: number | null;
  speed: number;
  traitName: string | null;
  fainted: boolean;
  /** 状态效果（label 已是展示文本，如「中毒」） */
  statusEffects: Array<{ label: string; stacks: number }>;
  /** 增益减益（kind: buff/debuff/other） */
  statBuffs: Array<{ label: string; stacks: number; kind: string; display?: string }>;
  /** 特性增益展示文本（特性名 → 「物攻+100%」；缺省空 → 无特性行） */
  traitBuffLabels?: Record<string, string>;
  /** 特性增益层数（name → stacks；与 labels 配套显示「×N」，缺省 undefined 兼容旧端） */
  trait_buffs?: Record<string, number>;
  /** 技能列表（cost 为 null 时表示未知/未下发，展示「-」） */
  skills: Array<{ name: string; type: string; power: number; category: string; cost: number | null }>;
  /** 会话BF（P3）：六维实际值（缺省 = 数据未下发，分区不渲染） */
  stats?: InfoPanelStats;
  /** 会话BF（P3）：血脉（'type'=系别 / 'leader'=首领；缺省/敌方防泄露不渲染） */
  bloodlineType?: string | null;
  /** 系别血脉属性名（仅 bloodlineType==='type' 时有意义） */
  bloodlineElement?: string | null;
}

/** 六维条目（标签复用 pet_detail_stat_* 键，顺序对齐 six_stats_section.dart） */
const SIX_STAT_ROWS: Array<{ key: keyof InfoPanelStats; labelKey: string }> = [
  { key: 'hp', labelKey: 'pet_detail_stat_hp' },
  { key: 'attack', labelKey: 'pet_detail_stat_attack' },
  { key: 'magicAttack', labelKey: 'pet_detail_stat_magic_attack' },
  { key: 'defense', labelKey: 'pet_detail_stat_defense' },
  { key: 'magicDefense', labelKey: 'pet_detail_stat_magic_defense' },
  { key: 'speed', labelKey: 'pet_detail_stat_speed' },
];

/** 分区标题（对齐 Flutter sections 的 _SectionTitle） */
function SectionTitle({ text }: { text: string }) {
  return <div style={{ fontSize: 12, fontWeight: 700, color: colors.textSecondary, marginBottom: 6 }}>{text}</div>;
}

/** 属性 pill（TypeIcon + 中文属性名，对齐 Flutter SkillDetail 的属性徽标） */
function TypePill({ type }: { type: string }) {
  return (
    <span style={{ display: 'inline-flex', alignItems: 'center', gap: 3, padding: '2px 6px', borderRadius: borderRadius.sm, background: `${colors.primary}14` }}>
      <TypeIcon type={type} size={12} />
      <span style={{ fontSize: 10, fontWeight: 700, color: colors.primary }}>{labelOf(TYPE_LABELS, type)}</span>
    </span>
  );
}

// ── 血脉徽标行（会话BF P3 · 对齐 pet_profile_section.dart 档案行） ──
function BloodlineRow({ pet }: { pet: InfoPanelPet }) {
  if (!pet.bloodlineType) return null;
  return (
    <div style={{ display: 'flex', alignItems: 'center', gap: 4 }}>
      <BloodlineBadge bloodlineType={pet.bloodlineType} bloodlineElement={pet.bloodlineElement} />
    </div>
  );
}

// ── 分区：状态概览 ──────────────────────────────────────────────
function StatusSummary({ pet }: { pet: InfoPanelPet }) {
  const { t } = useTranslation();
  if (pet.statusEffects.length === 0 && pet.statBuffs.length === 0) return null;
  return (
    <div>
      <SectionTitle text={t('battle_info_status')} />
      <div style={{ display: 'flex', flexWrap: 'wrap', gap: 4 }}>
        {pet.statusEffects.map((e, i) => (
          <span key={`se-${i}`} style={{ fontSize: 10, color: colors.error, background: tint(colors.error, 8), borderRadius: borderRadius.sm, padding: '2px 6px', fontWeight: 600 }}>
            {e.label}
            {e.stacks > 1 ? ` ×${e.stacks}` : ''}
          </span>
        ))}
        {pet.statBuffs.map((b, i) => {
          const color = b.kind === 'buff' ? battleState.positive : b.kind === 'debuff' ? battleState.negative : colors.textTertiary;
          return (
            <span key={`sb-${i}`} style={{ fontSize: 10, color, background: `${color}14`, borderRadius: borderRadius.sm, padding: '2px 6px', fontWeight: 600 }}>
              {b.display ?? `${b.label}${b.stacks > 1 ? ` ×${b.stacks}` : ''}`}
            </span>
          );
        })}
      </div>
    </div>
  );
}

// ── 分区：六维（会话BF P3 · 对齐 six_stats_section.dart，三列网格同 ready 详情卡） ──
function SixStats({ pet }: { pet: InfoPanelPet }) {
  const { t } = useTranslation();
  if (!pet.stats) return null;
  return (
    <div>
      <SectionTitle text={t('battle_info_six_stats')} />
      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(3, 1fr)', gap: 6 }}>
        {SIX_STAT_ROWS.map((row) => (
          <div
            key={row.key}
            style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', padding: '6px 8px', borderRadius: borderRadius.md, background: colors.surfaceSecondary, border: `1px solid ${colors.border}` }}
          >
            <span style={{ fontSize: 11, color: colors.textSecondary }}>{t(row.labelKey)}</span>
            <span style={{ fontSize: 12, fontWeight: 700, color: colors.text }}>{pet.stats?.[row.key] ?? 0}</span>
          </div>
        ))}
      </div>
    </div>
  );
}

// ── 分区：速度对比（双方实际速度 + 0~360 灰色对比条，对齐 SpeedCompareSection） ──
function SpeedCompare({ pet, oppositePet }: { pet: InfoPanelPet; oppositePet: InfoPanelPet | null }) {
  const { t } = useTranslation();
  if (!oppositePet) return null;
  const SCALE = 360;
  const bar = (v: number) => `${Math.max(0, Math.min(1, v / SCALE)) * 100}%`;
  return (
    <div>
      <SectionTitle text={t('battle_info_speed_compare')} />
      <div style={{ display: 'flex', alignItems: 'center', gap: 6, marginBottom: 4 }}>
        <span style={{ fontSize: 11, color: colors.primary, width: 72, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{pet.name}</span>
        <span style={{ flex: 1, height: 6, borderRadius: borderRadius.sm, background: colors.border, overflow: 'hidden' }}>
          <span style={{ display: 'block', width: bar(pet.speed), height: '100%', background: colors.primary }} />
        </span>
        <span style={{ fontSize: 12, fontWeight: 700, color: colors.primary, width: 34, textAlign: 'right' }}>{pet.speed}</span>
      </div>
      <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
        <span style={{ fontSize: 11, color: colors.error, width: 72, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{oppositePet.name}</span>
        <span style={{ flex: 1, height: 6, borderRadius: borderRadius.sm, background: colors.border, overflow: 'hidden' }}>
          <span style={{ display: 'block', width: bar(oppositePet.speed), height: '100%', background: colors.error }} />
        </span>
        <span style={{ fontSize: 12, fontWeight: 700, color: colors.error, width: 34, textAlign: 'right' }}>{oppositePet.speed}</span>
      </div>
    </div>
  );
}

// ── 分区：弱点抵抗（18 系攻击属性对防守方倍率，对齐 WeaknessSection） ──
function WeaknessResist({ pet, chart }: { pet: InfoPanelPet; chart: TypeChart | null }) {
  const { t } = useTranslation();
  const entries = useMemo(() => {
    if (!chart || pet.types.length === 0) return [];
    const allTypes = Object.keys(chart);
    return defenseView(chart, pet.types, allTypes).filter((e) => e.multiplier !== 1);
  }, [chart, pet.types]);
  const weaknesses = entries.filter((e) => e.multiplier > 1).sort((a, b) => b.multiplier - a.multiplier);
  const resistances = entries.filter((e) => e.multiplier < 1).sort((a, b) => a.multiplier - b.multiplier);
  const fmt = (m: number) => `${m}x`;
  return (
    <div>
      <SectionTitle text={t('battle_info_weakness')} />
      {weaknesses.length === 0 && resistances.length === 0 ? (
        <div style={{ fontSize: 11, color: colors.textTertiary }}>{t('battle_info_no_matchup')}</div>
      ) : (
        <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6 }}>
          {weaknesses.map((e) => (
            <span key={`w-${e.type}`} style={{ display: 'inline-flex', alignItems: 'center', gap: 3, padding: '2px 6px', borderRadius: borderRadius.r6, border: `1px solid ${colors.border}`, background: colors.surfaceSecondary }}>
              <TypeIcon type={e.type} size={14} />
              <span style={{ fontSize: 10, fontWeight: 700, color: '#2e7d32' }}>{fmt(e.multiplier)}</span>
            </span>
          ))}
          {resistances.map((e) => (
            <span key={`r-${e.type}`} style={{ display: 'inline-flex', alignItems: 'center', gap: 3, padding: '2px 6px', borderRadius: borderRadius.r6, border: `1px solid ${colors.border}`, background: colors.surfaceSecondary }}>
              <TypeIcon type={e.type} size={14} />
              <span style={{ fontSize: 10, fontWeight: 700, color: '#c62828' }}>{fmt(e.multiplier)}</span>
            </span>
          ))}
        </div>
      )}
    </div>
  );
}

// ── 分区：特性（图标 + 名 + 描述；图标对齐参考端 trait_icon.dart，缺失走 TraitIcon 首字兜底） ──
function TraitSection({
  pet,
  traitDescByName,
  traitIconByName,
}: {
  pet: InfoPanelPet;
  traitDescByName?: Record<string, string>;
  /** 特性名 → 图标 URL（调用方注入图鉴库；缺失 = TraitIcon 中性首字兜底） */
  traitIconByName?: Record<string, string | null>;
}) {
  const { t } = useTranslation();
  if (!pet.traitName) return null;
  const desc = traitDescByName?.[pet.traitName] ?? null;
  return (
    <div>
      <SectionTitle text={t('battle_info_trait')} />
      <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
        <TraitIcon iconUrl={traitIconByName?.[pet.traitName] ?? null} name={pet.traitName} size={20} />
        <div style={{ fontSize: 12, fontWeight: 700, color: colors.text }}>{pet.traitName}</div>
      </div>
      {desc && <div style={{ fontSize: 11, color: colors.textSecondary, marginTop: 2, lineHeight: 1.5 }}>{desc}</div>}
    </div>
  );
}

// ── 分区：技能类别标签（会话BF P3 迁 i18n；键 battle_cat_*） ──
const CATEGORY_KEY_BY_ID: Record<string, string> = {
  physical: 'battle_cat_physical',
  magical: 'battle_cat_magical',
  defense: 'battle_cat_defense',
  status: 'battle_cat_status',
};

/** 技能类别展示文本（attack/defense 旧类别 id 兜底原文） */
function categoryLabel(t: (k: string) => string, category: string): string {
  const key = CATEGORY_KEY_BY_ID[category];
  return key ? t(key) : category;
}

// ── 分区：技能列表 + 技能详情（对齐 SkillListSection / SkillDetailSection） ──
function SkillList({
  pet,
  skillDescByName,
}: {
  pet: InfoPanelPet;
  skillDescByName?: Record<string, string>;
}) {
  const { t } = useTranslation();
  const [selected, setSelected] = useState<string | null>(null);
  useEffect(() => {
    setSelected(null);
  }, [pet.id]);
  if (pet.skills.length === 0) return null;
  const selectedSkill = pet.skills.find((s) => s.name === selected) ?? null;
  const selectedDesc = selectedSkill ? skillDescByName?.[selectedSkill.name] ?? null : null;
  return (
    <div>
      <SectionTitle text={t('battle_info_skills')} />
      <div style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
        {pet.skills.map((s) => {
          const active = selected === s.name;
          return (
            <button
              key={s.name}
              data-testid={`info_skill_${s.name}`}
              onClick={() => setSelected(active ? null : s.name)}
              style={{
                display: 'flex',
                alignItems: 'center',
                gap: 8,
                padding: '6px 10px',
                borderRadius: borderRadius.md,
                border: `1px solid ${active ? colors.primary : colors.border}`,
                background: active ? colors.primarySoft : colors.surfaceSecondary,
                color: colors.text,
                cursor: 'pointer',
                textAlign: 'left',
              }}
            >
              <span style={{ fontSize: 12, fontWeight: 600 }}>{s.name}</span>
              {s.type && <TypePill type={s.type} />}
              <span style={{ marginLeft: 'auto', fontSize: 10, color: colors.textSecondary }}>
                {categoryLabel(t, s.category)} · {t('battle_info_pow_cost', { power: s.power || '-', cost: s.cost ?? '-' })}
              </span>
            </button>
          );
        })}
      </div>
      {/* 技能详情（点击技能行展开，对齐 Flutter 长按展示详情的 Web 化） */}
      {selectedSkill && (
        <div style={{ marginTop: 8, padding: 10, borderRadius: borderRadius.r10, background: colors.surfaceSecondary, border: `1px solid ${colors.border}` }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
            <span style={{ fontSize: 14, fontWeight: 700, color: colors.text }}>{selectedSkill.name}</span>
            {selectedSkill.type && <TypePill type={selectedSkill.type} />}
            <span style={{ fontSize: 10, color: colors.textSecondary, background: colors.border, borderRadius: borderRadius.sm, padding: '2px 6px', fontWeight: 700 }}>
              {categoryLabel(t, selectedSkill.category)}
            </span>
            <span style={{ fontSize: 10, color: colors.textSecondary, background: colors.border, borderRadius: borderRadius.sm, padding: '2px 6px', fontWeight: 700 }}>
              {t('battle_info_power', { power: selectedSkill.power > 0 ? selectedSkill.power : '——' })}
            </span>
          </div>
          {selectedDesc && <div style={{ fontSize: 11, color: colors.textSecondary, marginTop: 6, lineHeight: 1.5 }}>{selectedDesc}</div>}
        </div>
      )}
    </div>
  );
}

// ── 面板主体 ──────────────────────────────────────────────────────
export default function InfoPanel({
  pet,
  isEnemy,
  oppositePet = null,
  skillDescByName,
  traitDescByName,
  traitIconByName,
  usedSkillNames,
  testId,
}: {
  pet: InfoPanelPet;
  /** 敌方（影响主题色：红/蓝，对齐 Flutter enemyPrimary/allyPrimary） */
  isEnemy: boolean;
  /** 对方场上精灵（提供时渲染速度对比分区） */
  oppositePet?: InfoPanelPet | null;
  /** 技能描述（按技能名查，调用方注入技能库） */
  skillDescByName?: Record<string, string>;
  /** 特性描述（按特性名查，调用方注入特性库） */
  traitDescByName?: Record<string, string>;
  /** 特性图标 URL（按特性名查，调用方注入图鉴库；缺失走首字兜底） */
  traitIconByName?: Record<string, string | null>;
  /** 会话AV（P2）：敌方已释放技能名集合（调用方从本地 damage 事件提取）。
   * 对齐 battle_info_panel.dart _visibleSkills：敌方仅显示本场已释放过的技能（防泄露未携带技能）；
   * 缺省 = 不启用过滤（我方全量 / ready 只读卡）。双方一律剔除「聚能」（通用状态技能非携带技能）。 */
  usedSkillNames?: string[];
  testId?: string;
}) {
  const [chart, setChart] = useState<TypeChart | null>(null);
  useEffect(() => {
    let cancelled = false;
    loadTypeChart().then((c) => {
      if (!cancelled) setChart(c);
    });
    return () => {
      cancelled = true;
    };
  }, []);

  const usedSet = useMemo(() => (usedSkillNames ? new Set(usedSkillNames) : null), [usedSkillNames]);
  const visiblePet = useMemo(() => {
    const skills = pet.skills
      .filter((s) => s.name !== '聚能')
      .filter((s) => !isEnemy || !usedSet || usedSet.has(s.name));
    return usedSet || skills.length !== pet.skills.length ? { ...pet, skills } : pet;
  }, [pet, isEnemy, usedSet]);

  const accent = isEnemy ? colors.error : colors.primary;
  return (
    <div
      data-testid={testId}
      style={{ display: 'flex', flexDirection: 'column', gap: spacing.md, border: `1px solid ${tint(accent, 40)}`, borderRadius: borderRadius.lg, padding: spacing.sm, background: colors.surface }}
    >
      <BloodlineRow pet={visiblePet} />
      <StatusSummary pet={visiblePet} />
      <TraitBuffChips pet={visiblePet} />
      <SixStats pet={visiblePet} />
      <SpeedCompare pet={visiblePet} oppositePet={oppositePet} />
      <WeaknessResist pet={visiblePet} chart={chart} />
      <TraitSection pet={visiblePet} traitDescByName={traitDescByName} traitIconByName={traitIconByName} />
      <SkillList pet={visiblePet} skillDescByName={skillDescByName} />
    </div>
  );
}

/** 特性增益 chips（紫色系，对齐本地对战 battleView PetMetaLine；在线 trait_buffs 下发后展示）。 */
function TraitBuffChips({ pet }: { pet: InfoPanelPet }) {
  const entries = Object.entries(pet.traitBuffLabels ?? {});
  if (entries.length === 0) return null;
  const stacks = (pet as { trait_buffs?: Record<string, number> }).trait_buffs ?? {};
  return (
    <div>
      <div style={{ display: 'flex', flexWrap: 'wrap', gap: 4 }}>
        {entries.map(([k, label]) => (
          <span key={k} style={{ fontSize: 10, fontWeight: 600, color: '#AB47BC', background: '#AB47BC1f', borderRadius: borderRadius.sm, padding: '2px 6px' }}>
            {k} {label}
            {stacks[k] !== undefined && stacks[k] !== 1 ? ` ×${stacks[k]}` : ''}
          </span>
        ))}
      </div>
    </div>
  );
}
