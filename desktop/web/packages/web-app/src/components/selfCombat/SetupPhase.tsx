/**
 * 左右互搏 · 阵容设置阶段 + 首发选择阶段（对应 Flutter DebugBattleSetupPhase / StarterPhase · 网页版）
 *
 * Setup：队伍概览（左右对称）、阵容码导入、从已有阵容选择、快速填充、
 * 主场方选择、重演上局、开始对战。
 * Starter：双方首发精灵选择、确认首发。
 * 符合 L1-003（UI 仅渲染，回调由页面编排）、L2-005（const 优先）
 */
import { useMemo } from 'react';
import { useTranslation } from 'react-i18next';
import { colors, spacing, typography, tint, getTypeName, HarmonyCard, PetAvatar, petAvatarRadius, Modal, TypeIcon, borderRadius } from '@loyshowdown/shared-ui';
import type { Team } from '../../data/teamStore';
import { petAvatarUrlBySlot, type PetFamily, type PetFormEntry } from '../../data/petCatalog';
import { resolveSlotForm } from '../../core/readyPetSynthesis';
import { usePetFamilyMap } from '../../hooks/usePetFamilyMap';

/** 阵营标签颜色（队伍1 品牌 / 队伍2 警示红，对齐 Flutter labelColor:*/
export const SIDE_COLORS = { 0: colors.primary, 1: colors.error } as const;

/** 队伍概览侧栏（名称 + 共鸣魔法图标 + 6 头像行；对齐 Flutter debug_battle_setup_phase
 *  名称行右侧 ResonanceMagicIcon。Web 未内置 icons/resonance_magics 资源，按 Flutter
 *  加载失败兜底语义展示金色皇冠，tooltip 显示魔法名） */
function TeamOverviewSide({
  label,
  color,
  team,
  magicName,
}: {
  label: string;
  color: string;
  team: Team | null;
  magicName: string | null;
}) {
  const { t } = useTranslation();
  /** 家族字典（槽位头像形态级解析用；P0 修「头像串形态」） */
  const familyById = usePetFamilyMap();
  if (!team) {
    return (
      <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', gap: 8 }}>
        <span style={{ fontSize: 12, fontWeight: 600, color, background: tint(color, 12), borderRadius: borderRadius.r6, padding: '2px 8px' }}>
          {label}
        </span>
        <span style={{ fontSize: 12, color: colors.textTertiary }}>{t('self_battle_await_import')}</span>
      </div>
    );
  }
  return (
    <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', gap: 6, minWidth: 0 }}>
      <div style={{ display: 'flex', alignItems: 'center', gap: 6, maxWidth: '100%' }}>
        <span style={{ fontSize: 12, fontWeight: 600, color, background: tint(color, 12), borderRadius: borderRadius.r6, padding: '2px 8px', flexShrink: 0 }}>
          {label}
        </span>
        <span style={{ fontSize: 13, fontWeight: 600, color: colors.text, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
          {team.name}
        </span>
        {/* 共鸣魔法图标（对齐 Flutter ResonanceMagicIcon：金色皇冠兜底 + 魔法名 tooltip） */}
        {team.magicId != null && (
          <span
            data-testid="team_overview_magic"
            title={magicName ? t('self_battle_magic_title', { name: magicName }) : t('self_battle_magic_configured')}
            style={{
              width: 28,
              height: 28,
              flexShrink: 0,
              borderRadius: '50%',
              // 金色皇冠兜底（对齐 ResonanceMagicIcon）：底色原静态 #FFF8E1 在暗色下成亮斑，
              // 改 12% 透明金（tint/color-mix）——浅色渲染 ≈ #FFF8E1 族，暗色随底色自动加深；
              // 描边保留 #D9A514 静态（细描边无亮斑问题，金色语义不动）
              border: '1.5px solid #D9A514',
              background: tint('#D9A514', 12),
              display: 'inline-flex',
              alignItems: 'center',
              justifyContent: 'center',
              fontSize: 15,
              lineHeight: 1,
            }}
          >
            👑
          </span>
        )}
      </div>
      <div style={{ display: 'flex', flexWrap: 'wrap', justifyContent: 'center', gap: 4, maxWidth: 260 }}>
        {team.slots.map((s, i) =>
          s.pet ? (
            <div key={s.slotId} title={`${s.pet.name}${s.pet.nature ? ` · ${s.pet.nature}` : ''}`}>
              <PetAvatar name={s.pet.name} size={32} src={petAvatarUrlBySlot(familyById, s.pet) ?? undefined} />
            </div>
          ) : (
            <div key={s.slotId} style={{ width: 32, height: 32, borderRadius: petAvatarRadius(32), border: `1px dashed ${colors.border}`, display: 'flex', alignItems: 'center', justifyContent: 'center', fontSize: 12, color: colors.textTertiary }}>
              {i + 1}
            </div>
          ),
        )}
      </div>
    </div>
  );
}

/** 队伍概览（左右对手+ 分隔线） */
function TeamOverview({ team0, team1, magicNameById }: { team0: Team | null; team1: Team | null; magicNameById: Record<number, string> }) {
  const { t } = useTranslation();
  return (
    <HarmonyCard style={{ marginBottom: spacing.md }}>
      <div style={{ display: 'flex', alignItems: 'flex-start', gap: 12 }}>
        <div style={{ flex: 1, minWidth: 0 }}>
          <TeamOverviewSide
            label={t('self_battle_team1')}
            color={SIDE_COLORS[0]}
            team={team0}
            magicName={team0?.magicId != null ? (magicNameById[team0.magicId] ?? null) : null}
          />
        </div>
        <div style={{ width: 1, height: 60, background: colors.border, flexShrink: 0 }} />
        <div style={{ flex: 1, minWidth: 0 }}>
          <TeamOverviewSide
            label={t('self_battle_team2')}
            color={SIDE_COLORS[1]}
            team={team1}
            magicName={team1?.magicId != null ? (magicNameById[team1.magicId] ?? null) : null}
          />
        </div>
      </div>
    </HarmonyCard>
  );
}

/** 错误横幅 */
function ErrorBanner({ message }: { message: string }) {
  return (
    <div style={{ background: tint(colors.error, 10), borderRadius: borderRadius.md, padding: 10, display: 'flex', alignItems: 'center', gap: 8, marginBottom: spacing.md }}>
      <span style={{ color: colors.error }}>⚠️</span>
      <span style={{ fontSize: 13, color: colors.error }}>{message}</span>
    </div>
  );
}

/** 阵容码输入区（双方文本框） */
function TeamCodeInputRow({
  code0,
  code1,
  onChange0,
  onChange1,
}: {
  code0: string;
  code1: string;
  onChange0: (v: string) => void;
  onChange1: (v: string) => void;
}) {
  const { t } = useTranslation();
  const fieldStyle: React.CSSProperties = {
    width: '100%',
    minHeight: 72,
    padding: 8,
    borderRadius: borderRadius.md,
    border: `1px solid ${colors.border}`,
    background: colors.surface,
    color: colors.text,
    fontSize: 12,
    fontFamily: 'monospace',
    resize: 'vertical',
    boxSizing: 'border-box',
  };
  return (
    <HarmonyCard style={{ marginBottom: spacing.md }}>
      <div style={{ display: 'flex', gap: spacing.md, flexWrap: 'wrap' }}>
        <div style={{ flex: 1, minWidth: 200 }}>
          <textarea data-testid="code0_input" value={code0} onChange={(e) => onChange0(e.target.value)} placeholder={t('self_battle_import_placeholder', { side: t('self_battle_team1') })} style={fieldStyle} />
        </div>
        <div style={{ flex: 1, minWidth: 200 }}>
          <textarea data-testid="code1_input" value={code1} onChange={(e) => onChange1(e.target.value)} placeholder={t('self_battle_import_placeholder', { side: t('self_battle_team2') })} style={fieldStyle} />
        </div>
      </div>
    </HarmonyCard>
  );
}

/** Setup 阶段 props */
export interface SetupPhaseProps {
  team0: Team | null;
  team1: Team | null;
  code0: string;
  code1: string;
  isImporting: boolean;
  importWarning: string | null;
  errorMessage: string | null;
  homeSideIdx: 0 | 1;
  teams: Team[];
  /** 共鸣魔法 item_id → 展示名（队伍概览图标 tooltip；页面从 resonance_magics.json 装载） */
  magicNameById?: Record<number, string>;
  hasLastBattle: boolean;
  hasReplayableHistory: boolean;
  lastBattleTurnCount: number | null;
  onCodeChange0: (v: string) => void;
  onCodeChange1: (v: string) => void;
  onImportBoth: () => void;
  onSelectTeam: (sideIdx: 0 | 1) => void;
  onQuickFill: () => void;
  onSetHomeSide: (idx: 0 | 1) => void;
  onReplayLast: () => void;
  onStart: () => void;
}

/** 阵容设置阶段 */
export function SetupPhase(p: SetupPhaseProps) {
  const { t } = useTranslation();
  const magicNameById = p.magicNameById ?? {};
  return (
    <div>
      <TeamOverview team0={p.team0} team1={p.team1} magicNameById={magicNameById} />
      {p.errorMessage && <ErrorBanner message={p.errorMessage} />}

      <TeamCodeInputRow code0={p.code0} code1={p.code1} onChange0={p.onCodeChange0} onChange1={p.onCodeChange1} />

      <button
        data-testid="import_codes"
        onClick={p.onImportBoth}
        disabled={p.isImporting}
        style={primaryBtn(p.isImporting ? undefined : colors.primary)}
      >
        {p.isImporting ? t('self_battle_importing') : t('self_battle_import_both')}
      </button>

      {/* 从已有阵容选择 */}
      <HarmonyCard style={{ marginTop: spacing.md, marginBottom: spacing.md }}>
        <div style={{ fontSize: 14, fontWeight: 600, color: colors.text, marginBottom: 12 }}>{t('self_battle_pick_from_saved')}</div>
        <div style={{ display: 'flex', gap: 12 }}>
          <button data-testid="pick_team0" onClick={() => p.onSelectTeam(0)} style={secondaryBtn()}>
            {t('self_battle_pick_team', { side: t('self_battle_team1') })}
          </button>
          <button data-testid="pick_team1" onClick={() => p.onSelectTeam(1)} style={secondaryBtn()}>
            {t('self_battle_pick_team', { side: t('self_battle_team2') })}
          </button>
        </div>
      </HarmonyCard>

      {/* 快速填充（上局阵容配置*/}
      {p.hasLastBattle && (
        <button
          data-testid="quick_fill"
          onClick={p.onQuickFill}
          style={{ ...primaryBtn(colors.primary), marginBottom: spacing.md, opacity: 0.9 }}
        >
          <span style={{ fontWeight: 600 }}>{t('self_battle_quick_fill')}</span>
          <span style={{ fontSize: 11, opacity: 0.85 }}>{t('self_battle_quick_fill_hint')}</span>
        </button>
      )}

      {/* 主场方选择 */}
      <HarmonyCard style={{ marginBottom: spacing.md }}>
        <div style={{ fontSize: 14, fontWeight: 600, color: colors.text }}>{t('self_battle_home_side')}</div>
        <div style={{ fontSize: 12, color: colors.textTertiary, marginTop: 4, marginBottom: 12 }}>{t('self_battle_home_side_hint')}</div>
        <div style={{ display: 'flex', gap: 12 }}>
          {([0, 1] as const).map((idx) => (
            <button
              key={idx}
              data-testid={`home_side_${idx}`}
              onClick={() => p.onSetHomeSide(idx)}
              style={{
                flex: 1,
                padding: '10px 0',
                borderRadius: borderRadius.lg,
                border: `1.5px solid ${p.homeSideIdx === idx ? tint(SIDE_COLORS[idx], 40) : tint(SIDE_COLORS[idx], 20)}`,
                background: p.homeSideIdx === idx ? tint(SIDE_COLORS[idx], 12) : 'transparent',
                color: p.homeSideIdx === idx ? SIDE_COLORS[idx] : tint(SIDE_COLORS[idx], 60),
                fontWeight: 600,
                fontSize: 14,
                cursor: 'pointer',
              }}
            >
              {idx === 0 ? t('self_battle_team1') : t('self_battle_team2')}
            </button>
          ))}
        </div>
      </HarmonyCard>

      {p.importWarning && (
        <div style={{ fontSize: 13, color: colors.warning, marginBottom: spacing.md }}>{p.importWarning}</div>
      )}

      {p.hasReplayableHistory && (
        <button data-testid="replay_last" onClick={p.onReplayLast} style={secondaryBtn({ marginBottom: spacing.md })}>
          {p.lastBattleTurnCount != null ? t('self_battle_replay_last_turns', { num: p.lastBattleTurnCount }) : t('self_battle_replay_last')}
        </button>
      )}

      <button data-testid="start_battle" onClick={p.onStart} disabled={!(p.team0 && p.team1)} style={primaryBtn(p.team0 && p.team1 ? colors.primary : undefined)}>
        {t('self_battle_start')}
      </button>
    </div>
  );
}

/** 首发选择阶段 */
export function StarterPhase({
  team0,
  team1,
  starter0,
  starter1,
  errorMessage,
  catalog,
  onSelect0,
  onSelect1,
  onConfirm,
}: {
  team0: Team | null;
  team1: Team | null;
  starter0: number | null;
  starter1: number | null;
  errorMessage: string | null;
  /** 精灵图鉴（首effect_chip 展示属% HP/速度/特性用户*/
  catalog: PetFamily[];
  onSelect0: (i: number) => void;
  onSelect1: (i: number) => void;
  onConfirm: () => void;
}) {
  const { t } = useTranslation();
  /** 家族字典（槽位头像形态级解析用；复用 catalog，避免再次异步装载） */
  const familyById = useMemo(() => new Map(catalog.map((f) => [f.id, f])), [catalog]);
  const chip = (side: Team | null, starter: number | null, onSelect: (i: number) => void, accent: string, sideLabel: string, sideIdx: 0 | 1) => {
    if (!side) return null;
    // 压缩槽列表：与 SelfCombatPage.teamToWasmPets 同口径（resolveSlotForm 单点链；
    // 解析失败 = 该精灵进不了引擎 = 不进首发选择）。onSelect 传**压缩下标**——
    // 2026-10-30 修复：旧实现传原始槽位号（中间空槽占号），而 confirmStarter 对
    // 压缩数组做 reorder，队伍带空槽/未知精灵时选 A 实际上场 B（索引域错位）。
    const formMapForSlots = new Map<number, PetFormEntry>();
    catalog.forEach((fam) => fam.forms.forEach((f) => formMapForSlots.set(f.formId, f)));
    const playable = side.slots.flatMap((s) => {
      if (!s.pet) return [];
      const form = resolveSlotForm(s.pet, catalog, formMapForSlots);
      return form ? [{ slot: s, pet: s.pet, form }] : [];
    });
    return (
      <div>
        <div style={{ fontSize: 14, fontWeight: 600, color: colors.text, marginBottom: 8 }}>{t('self_battle_starter_title', { side: sideLabel })}</div>
        <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8 }}>
          {playable.map(({ slot: s, pet: sPet, form }, pi) => {
            const types = [form.primaryType, form.secondaryType].filter((t2): t2 is string => Boolean(t2));
            const selected = starter === pi;
            return (
              <button
                key={s.slotId}
                data-testid={`starter_${sideIdx}_${pi}`}
                onClick={() => onSelect(pi)}
                style={{
                  padding: '10px 12px',
                  borderRadius: borderRadius.lg,
                  border: `${selected ? 2 : 1}px solid ${selected ? accent : colors.border}`,
                  background: selected ? tint(accent, 10) : colors.surfaceSecondaryStrong,
                  cursor: 'pointer',
                  textAlign: 'left',
                }}
              >
                <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                  <PetAvatar name={sPet.name} size={20} src={petAvatarUrlBySlot(familyById, sPet) ?? undefined} />
                  <span style={{ fontSize: 14, fontWeight: selected ? 600 : 400, color: colors.text }}>{sPet.name}</span>
                </div>
                {/* 属性标签（对齐 Flutter 主属encTypeChip；标签走 type_name_* i18n 键） */}
                {types.length > 0 && (
                  <div style={{ display: 'flex', gap: 4, marginTop: 4 }}>
                    {types.map((tp) => (
                      <span
                        key={tp}
                        style={{
                          display: 'inline-flex',
                          alignItems: 'center',
                          gap: 4,
                          fontSize: 10,
                        }}
                      >
                        <TypeIcon type={tp} size={14} />
                        {getTypeName(t, tp)}
                      </span>
                    ))}
                  </div>
                )}
                <div style={{ fontSize: 11, color: colors.textTertiary, marginTop: 2 }}>
                  {t('self_battle_starter_stats', { hp: form ? form.baseStats.hp : '-', speed: form ? form.baseStats.speed : '-' })}
                </div>
                {form?.trait?.name && (
                  <div style={{ fontSize: 10, color: colors.textTertiary, marginTop: 2 }}>{t('self_battle_trait_prefix', { name: form.trait.name })}</div>
                )}
              </button>
            );
          })}
        </div>
      </div>
    );
  };

  return (
    <div>
      {errorMessage && <ErrorBanner message={errorMessage} />}
      {chip(team0, starter0, onSelect0, SIDE_COLORS[0], t('self_battle_team1'), 0)}
      <div style={{ height: 16 }} />
      {chip(team1, starter1, onSelect1, SIDE_COLORS[1], t('self_battle_team2'), 1)}
      <div style={{ height: 20 }} />
      <button data-testid="confirm_starter" onClick={onConfirm} disabled={starter0 == null || starter1 == null} style={primaryBtn(starter0 != null && starter1 != null ? colors.primary : undefined)}>
        {t('self_battle_confirm_starter')}
      </button>
    </div>
  );
}

/** 队伍选择弹窗（从队伍库选择，侧栏复用） */
export function TeamSelectModal({
  open,
  title,
  teams,
  onClose,
  onSelect,
}: {
  open: boolean;
  title: string;
  teams: Team[];
  onClose: () => void;
  onSelect: (team: Team) => void;
}) {
  const { t } = useTranslation();
  /** 家族字典（槽位头像形态级解析用；P0 修「头像串形态」） */
  const familyById = usePetFamilyMap();
  return (
    <Modal open={open} onClose={onClose} title={title} maxWidth={480}>
      {teams.length === 0 ? (
        <div style={{ ...typography.body, color: colors.textTertiary, textAlign: 'center', padding: spacing.lg }}>
          {t('self_battle_no_saved_teams')}
        </div>
      ) : (
        teams.map((team) => (
          <button
            key={team.id}
            data-testid="team_opt"
            onClick={() => onSelect(team)}
            style={{
              width: '100%',
              padding: 10,
              borderRadius: borderRadius.r10,
              border: `1px solid ${colors.border}`,
              background: colors.surfaceSecondaryStrong,
              cursor: 'pointer',
              marginBottom: spacing.sm,
              textAlign: 'left',
            }}
          >
            <div style={{ fontSize: 14, fontWeight: 600, color: colors.text }}>
              {t('self_battle_team_slot_count', { name: team.name, num: team.slots.filter((s) => s.pet).length })}
            </div>
            <div style={{ display: 'flex', gap: 4, marginTop: 6 }}>
              {team.slots.slice(0, 6).map((s, i) =>
                s.pet ? <PetAvatar key={s.slotId} name={s.pet.name} size={26} src={petAvatarUrlBySlot(familyById, s.pet) ?? undefined} /> : <div key={i} style={{ width: 26, height: 26, borderRadius: petAvatarRadius(26), border: `1px dashed ${colors.border}` }} />,
              )}
            </div>
          </button>
        ))
      )}
    </Modal>
  );
}

/** 主按图鉴号浏览所有精灵及形态*/
export function primaryBtn(color?: string): React.CSSProperties {
  return {
    width: '100%',
    padding: '12px 0',
    borderRadius: borderRadius.round,
    border: 'none',
    background: color ?? colors.borderStrong,
    color: color ? '#fff' : colors.textTertiary,
    fontWeight: 600,
    fontSize: 15,
    cursor: color ? 'pointer' : 'not-allowed',
  };
}

/** 次级按钮 */
export function secondaryBtn(extra?: React.CSSProperties): React.CSSProperties {
  return {
    flex: 1,
    padding: '10px 0',
    borderRadius: borderRadius.round,
    border: `1px solid ${colors.borderStrong}`,
    background: colors.surface,
    color: colors.text,
    cursor: 'pointer',
    fontWeight: 600,
    fontSize: 13,
    ...extra,
  };
}
