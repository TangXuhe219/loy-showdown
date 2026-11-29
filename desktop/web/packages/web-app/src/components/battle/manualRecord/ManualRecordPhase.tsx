/**
 * 手动记录模式 · 主组件（ADR-082 · 2026-10-04 用户定调：Web 对战助手 = 手动记录
 * 双方操作的悬浮助手；交互参考浮窗手动记录窗 V54~V65 人工金标准形态）。
 *
 * 职责边界（L1-003/L2-008）：本组件只管记录草稿 UI（12 槽/技能池/时间线/血量/
 * 撤销两件套/结算），引擎同步（揭示回填→推进→真值注入→重放回退）由页面层
 * （SelfCombatPage）执行——onCommit 上抛草稿，页面同步成功后推进回合。
 *
 * 撤销两件套（用户 2026-10-04 点名，防点错刚需）：
 * - 撤销单条：40 步草稿快照栈（浮窗 V55 同构）；
 * - 撤销整回合：页面重放回退（引擎确定性保证），成功后恢复该回合草稿到编辑态
 *   并回退 ★N 计数（从 committed 派生，天然回退）。
 */
import type { ReactNode } from 'react';
import { useMemo, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { colors, spacing, tint, HarmonyCard, Modal, borderRadius } from '@loyshowdown/shared-ui';
import type { PetFamily } from '../../../data/petCatalog';
import type { SkillEntry } from '../../../data/skillCatalog';
import { filterItems } from '../../../core/search/searchCore';
import type { BattleSnapshot } from '../../../wasm/battleCore';
import SkillPoolPanel, { type PoolSkillItem } from './SkillPoolPanel';
import { stripSkillMarker } from './engineSync';
import type { ManualRoundDraft, TimelineEntry } from './types';
import { emptyDraft } from './types';

/** 愿力冲击 18 属性变体（对齐浮窗记录窗 V47 清单：图鉴无同名条目的置顶搜索项）。 */
const SWIFT_IMPACT_VARIANTS = [
  '愿力冲击（普通系）', '愿力冲击（草系）', '愿力冲击（火系）', '愿力冲击（水系）',
  '愿力冲击（光系）', '愿力冲击（地系）', '愿力冲击（冰系）', '愿力冲击（龙系）',
  '愿力冲击（电系）', '愿力冲击（毒系）', '愿力冲击（虫系）', '愿力冲击（武系）',
  '愿力冲击（翼系）', '愿力冲击（萌系）', '愿力冲击（幽系）', '愿力冲击（恶系）',
  '愿力冲击（机械系）', '愿力冲击（幻系）',
];

export interface ManualRecordPhaseProps {
  snapshot: BattleSnapshot;
  catalog: PetFamily[];
  skillMap: Map<number, SkillEntry>;
  /** 敌方形态 sidecar（图鉴学习面取数源；BattleAssistantPage 按首发重排写入）。 */
  enemyForms: Array<{ petName: string; formName: string }>;
  /** 敌方技能揭示集（pet → 已揭示技能名）。 */
  revealedByPet: Map<string, string[]>;
  /** 共鸣魔法表（item_id → 名）。 */
  magicNameById: Record<number, string>;
  /** 当前记录回合号（1 起）。 */
  roundNo: number;
  canUndoRound: boolean;
  /** 提交本回合（页面执行引擎同步；成功后回合号由页面推进）。
   *  返回应对成功自动补记后的修正 draft（无补记 = null）——组件据此同步摘要与 ★N。 */
  onCommit: (draft: ManualRoundDraft) => ManualRoundDraft | null;
  /** 撤销整回合（页面重放回退；返回 true = 成功，组件恢复该回合草稿）。 */
  onUndoRound: () => boolean;
  /** 结算（真实对局结果由用户裁定，引擎 finished 不自动触发）。 */
  onSettle: (result: 'win' | 'loss' | 'runaway') => void;
  settled: boolean;
  /**
   * 并列侧卡（2026-10-05 用户口径：桌面端速度线与记录对局并列，主卡左/侧卡右；
   * 时间线卡与已记录卡为第二行两卡，整体底齐平）。grid auto-fit——宽屏两列、
   * 窄屏自动单列（移动端顺序=主卡→侧卡→时间线→已记录纵排）。
   */
  asideSlot?: ReactNode;
}

/** 侧槽位条（我 0-5 / 敌 6-11 同构）：点击=选中（换人模式下=记录换人），☠=阵亡 toggle。 */
function SideSlotBar({
  sideLabel,
  accent,
  pets,
  currentIdx,
  deaths,
  pickPet,
  switchMode,
  onPickSlot,
}: {
  sideLabel: string;
  accent: string;
  pets: Array<{ name: string; fainted: boolean }>;
  currentIdx: number;
  deaths: string[];
  pickPet: string;
  switchMode: boolean;
  onPickSlot: (name: string) => void;
}) {
  const { t } = useTranslation();
  return (
    <div>
      <div style={{ fontSize: 11, fontWeight: 600, color: accent, marginBottom: 4 }}>
        {sideLabel}
        {switchMode && <span style={{ color: colors.warning, marginLeft: 6 }}>{t('manual_record_switch_hint')}</span>}
      </div>
      <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6 }}>
        {pets.map((p, i) => {
          const selected = p.name === pickPet;
          const dead = p.fainted || deaths.includes(p.name);
          return (
            <button
              key={`${p.name}-${i}`}
              type="button"
              data-testid={`manual_slot_${p.name}`}
              onClick={() => onPickSlot(p.name)}
              style={{
                padding: '4px 10px',
                borderRadius: borderRadius.round,
                border: `1.5px solid ${selected ? accent : dead ? colors.error : colors.border}`,
                background: dead ? tint(colors.error, 12) : selected ? tint(accent, 10) : colors.surfaceSecondary,
                color: dead ? colors.error : colors.text,
                fontSize: 12,
                cursor: 'pointer',
                textDecoration: dead ? 'line-through' : 'none',
              }}
            >
              {p.name}
              {i === currentIdx ? ' ✓' : ''}
            </button>
          );
        })}
      </div>
    </div>
  );
}

export default function ManualRecordPhase({
  snapshot,
  catalog,
  skillMap,
  asideSlot,
  enemyForms,
  revealedByPet,
  magicNameById,
  roundNo,
  canUndoRound,
  onCommit,
  onUndoRound,
  onSettle,
  settled,
}: ManualRecordPhaseProps) {
  const { t } = useTranslation();
  const mySide = snapshot.sides[0];
  const enemySide = snapshot.sides[1];

  // ── 编辑态（草稿 + 出战宠选择 + 撤销栈）──
  const [pickSide, setPickSide] = useState<'my' | 'enemy'>('my');
  const [pickPet, setPickPet] = useState<string>(mySide?.pets[mySide.current_idx]?.name ?? '');
  const [draft, setDraft] = useState<ManualRoundDraft>(emptyDraft());
  const draftUndoRef = useRef<ManualRoundDraft[]>([]);
  const [switchMode, setSwitchMode] = useState(false);
  /** 已提交回合存档（摘要行 + ★N 派生源 + 整回合倒退的恢复源）。 */
  const [committed, setCommitted] = useState<Array<{ round: number; draft: ManualRoundDraft; summary: string }>>([]);
  // 浮层状态：技能搜索 / 进化 / 共鸣
  const [searchOpen, setSearchOpen] = useState(false);
  const [searchKw, setSearchKw] = useState('');
  const [customSkill, setCustomSkill] = useState('');
  const [evolveOpen, setEvolveOpen] = useState(false);
  const [magicOpen, setMagicOpen] = useState(false);

  /** 单步撤销统一写入口（先存快照再改；上限 40 步，浮窗 V55 同构）。 */
  const mutateDraft = (update: (d: ManualRoundDraft) => ManualRoundDraft) => {
    draftUndoRef.current.push(draft);
    if (draftUndoRef.current.length > 40) draftUndoRef.current.shift();
    setDraft(update);
  };
  const resetDraft = (next: ManualRoundDraft) => {
    draftUndoRef.current = [];
    setDraft(next);
  };
  const undoOne = () => {
    const prev = draftUndoRef.current.pop();
    if (prev) setDraft(prev);
  };

  /** ★N 已用计数（从已提交草稿派生——整回合倒退后天然回退，浮窗 V54 bug 的根治形态）。 */
  const usedSkills = useMemo(() => {
    const m = new Map<string, number>();
    for (const c of committed) {
      for (const e of c.draft.timeline) {
        if (e.kind !== 'skill' || !e.pet || !e.text) continue;
        const { base } = stripSkillMarker(e.text);
        const k = `${e.pet}::${base}`;
        m.set(k, (m.get(k) ?? 0) + 1);
      }
    }
    return m;
  }, [committed]);

  /** 摘要行（时间线原序流式呈现，浮窗 V54 形态）。 */
  const summaryOf = (r: number, d: ManualRoundDraft): string => {
    const bits = d.timeline.map((e) => {
      const pfx = e.side === 'my' ? '我' : '敌';
      if (e.kind === 'faint') return `☠${e.pet}`;
      if (e.kind === 'switch') return `${pfx}·${e.from ?? '?'}→${e.pet}`;
      if (e.kind === 'magic') return `${pfx}·✦${e.text}`;
      if (e.kind === 'evolve') return `${pfx}·进化→${e.text}`;
      return `${pfx}·${e.pet}${e.text}`;
    });
    const hp = [d.myHp !== '' && `我${d.myHp}`, d.enemyHp !== '' && `敌${d.enemyHp}%`].filter(Boolean).join('/');
    const fm = d.firstMove === 'my' ? ' 先:我' : d.firstMove === 'enemy' ? ' 先:敌' : d.firstMove === 'unknown' ? ' 先:?' : '';
    return `R${r} ${bits.join(' → ')}${hp ? ` [${hp}]` : ''}${fm}`;
  };

  // ── 技能池（三层来源：我方=引擎真配置；敌方=图鉴学习面+揭示集；聚能恒补）──
  const poolSkills = useMemo<PoolSkillItem[]>(() => {
    if (!pickPet) return [];
    const skillByName = (name: string): SkillEntry | undefined => {
      for (const s of skillMap.values()) if (s.name === name) return s;
      return undefined;
    };
    const mk = (names: Iterable<string>): PoolSkillItem[] =>
      [...new Set(names)].map((name) => ({
        name,
        used: usedSkills.get(`${pickPet}::${name}`) ?? 0,
        category: skillByName(name)?.category ?? 'other',
        // 属性（图标/类型色消费；「聚能」等图鉴缺条兜底 normal）
        type: skillByName(name)?.type ?? 'normal',
      }));
    if (pickSide === 'my') {
      const pet = mySide?.pets.find((p) => p.name === pickPet);
      return pet ? mk(pet.skills.map((s) => s.name)) : [];
    }
    // 敌方：sidecar 形态优先（局头敌方槽选定的精确形态）→ 图鉴家族兜底；
    // 学习面 = 形态匹配 form.skills（缺省家族首形态）+ 已揭示集
    const sidecar = enemyForms.find((f) => f.petName === pickPet || `${f.petName}（${f.formName}）` === pickPet);
    const fam = catalog.find(
      (f) => f.name === (sidecar?.petName ?? pickPet) || f.forms.some((fm) => `${f.name}（${fm.formName ?? ''}）` === pickPet),
    );
    const formMatch = fam?.forms.find(
      (fm) => `${fam.name}（${fm.formName ?? ''}）` === pickPet || fm.formName === pickPet || fm.formName === sidecar?.formName,
    );
    const learnIds = (formMatch ?? fam?.forms[0])?.skills ?? [];
    const learnNames = learnIds
      .map((l) => skillMap.get(l.skillId)?.name)
      .filter((n): n is string => Boolean(n));
    const revealed = revealedByPet.get(pickPet) ?? [];
    return mk(['聚能', ...learnNames, ...revealed]);
  }, [pickSide, pickPet, mySide, catalog, skillMap, usedSkills, revealedByPet, enemyForms]);

  // ── 交互回调 ──
  const pickSlot = (side: 'my' | 'enemy', name: string) => {
    if (switchMode && side === pickSide) {
      // 记录换人（from=换下者，摘要「岚鸟→迪莫」形态）+ 技能池跟随换上的宠。
      // 2026-10-05 用户口径：**自动重排**——换人阶段（2.3）引擎上固定先于技能阶段
      //（2.4），用户先点技能后点换人时，switch 条目自动插到该侧第一条 skill 之前
      //（点击顺序=真实时序的例外纠正；faint 阵亡条目不参与——阵亡是结算产物，
      // 发生时点保真）。重排同时让速度推断（firstSpeedActionOf）与引擎编译读到
      // 与阶段模型一致的顺序。
      const from = pickPet;
      mutateDraft((d) => {
        const entry: TimelineEntry = { side, kind: 'switch', pet: name, text: name, from };
        const firstSkillIdx = d.timeline.findIndex((e) => e.side === side && e.kind === 'skill');
        const timeline = firstSkillIdx >= 0
          ? [...d.timeline.slice(0, firstSkillIdx), entry, ...d.timeline.slice(firstSkillIdx)]
          : [...d.timeline, entry];
        return { ...d, timeline };
      });
      setPickPet(name);
      setSwitchMode(false);
      return;
    }
    setPickSide(side);
    setPickPet(name);
  };

  const toggleDeath = (side: 'my' | 'enemy', name: string) => {
    mutateDraft((d) => {
      const has = d.deaths.some((x) => x.side === side && x.pet === name);
      return {
        ...d,
        deaths: has ? d.deaths.filter((x) => !(x.side === side && x.pet === name)) : [...d.deaths, { side, pet: name }],
        timeline: has
          ? d.timeline.filter((e) => !(e.kind === 'faint' && e.side === side && e.pet === name))
          : [...d.timeline, { side, kind: 'faint', pet: name, text: '' }],
      };
    });
  };

  const pickSkill = (name: string) => {
    mutateDraft((d) => ({
      ...d,
      timeline: [...d.timeline, { side: pickSide, kind: 'skill', pet: pickPet, text: name }],
    }));
  };

  /** 明/暗后缀：附加到本侧最后一条技能（浮窗 V63 同构）。「应对！」前缀已废弃
   *  手动标记（2026-10-05 用户口径：引擎自动判定双方技能符合应对条件即触发——
   *  autoPatchCounterSuccess 提交后补前缀，手动标记冗余，与悬浮记录窗同结论）。 */
  const applyMarker = (marker: 'light' | 'dark') => {
    mutateDraft((d) => {
      const tl = [...d.timeline];
      for (let i = tl.length - 1; i >= 0; i--) {
        if (tl[i].side === pickSide && tl[i].kind === 'skill') {
          const { base, choice } = stripSkillMarker(tl[i].text);
          if (choice !== marker) {
            tl[i] = { ...tl[i], text: `${base}·${marker === 'light' ? '明' : '暗'}` };
          }
          break;
        }
      }
      return { ...d, timeline: tl };
    });
  };
  const canSuffix = draft.timeline.some((e) => e.side === pickSide && e.kind === 'skill');

  const pickMagic = (name: string) => {
    mutateDraft((d) => ({
      ...d,
      timeline: [...d.timeline, { side: pickSide, kind: 'magic', pet: '', text: `共鸣→${name}` }],
    }));
    setMagicOpen(false);
  };

  const pickEvolve = (label: string) => {
    mutateDraft((d) => ({
      ...d,
      timeline: [...d.timeline, { side: pickSide, kind: 'evolve', pet: pickPet, text: label }],
    }));
    setEvolveOpen(false);
    // 进化后技能池跟随新形态（pickPet 切换为「名（形态）」标签）
    setPickPet(label);
  };

  // ── 提交 / 撤销整回合 / 结算 ──
  // 门禁 = 至少一侧有动作条目（含进化——纯进化回合也推进引擎形态替换，ADR-082 余项 4）
  const canCommit = draft.timeline.some((e) => e.kind === 'skill' || e.kind === 'switch' || e.kind === 'magic' || e.kind === 'evolve');
  /** 防重入锁（2026-10-05：实测双击/事件重复派发会双跑 commitRound → 引擎 battleStepBoth
   *  双推进 + committed 双条目；onCommit 为同步链，锁在本次调用栈内自恢复）。 */
  const committingRef = useRef(false);
  const commitRound = () => {
    if (!canCommit || settled || committingRef.current) return;
    committingRef.current = true;
    try {
    // 应对成功自动补记：页面从引擎事件流判定后返回修正 draft（无补记 = null）
    const patchedDraft = onCommit(draft) ?? draft;
    const summary = summaryOf(roundNo, patchedDraft);
    setCommitted((c) => [...c, { round: roundNo, draft: patchedDraft, summary }]);
    // 出战宠接力：该侧最后一个换人目标为下回合初始选中宠
    const lastSwitchOf = (side: 'my' | 'enemy') =>
      [...draft.timeline].reverse().find((e) => e.side === side && e.kind === 'switch')?.pet ?? null;
    const nextMy = lastSwitchOf('my') ?? mySide?.pets[mySide.current_idx]?.name ?? '';
    const nextEnemy = lastSwitchOf('enemy') ?? enemySide?.pets[enemySide.current_idx]?.name ?? '';
    setPickPet(pickSide === 'my' ? nextMy : nextEnemy);
    resetDraft(emptyDraft());
    } finally {
      committingRef.current = false;
    }
  };

  const undoRound = () => {
    if (settled || !canUndoRound || committed.length === 0) return;
    const ok = onUndoRound();
    if (!ok) return;
    const last = committed[committed.length - 1];
    setCommitted((c) => c.slice(0, -1));
    resetDraft(last.draft); // 恢复该回合草稿到编辑态（★N 由 committed 派生，天然回退）
  };

  // ── 搜索候选（全表 + 愿力冲击变体置顶 + 自定义名）──
  const searchList = useMemo(() => {
    const all = [...skillMap.values()].map((s) => s.name).filter(Boolean).sort();
    // 统一搜索核心（ADR-121）：字段=技能名（变体清单与全表同口径；空查询返回原列表）
    const variants = filterItems(SWIFT_IMPACT_VARIANTS, searchKw, (v) => [v]);
    const names = filterItems(all, searchKw, (n) => [n]).slice(0, 40);
    return [...variants, ...names.filter((n) => !variants.includes(n))];
  }, [skillMap, searchKw]);

  const evolveForms = useMemo(() => {
    const fam = catalog.find(
      (f) => f.name === pickPet || f.forms.some((fm) => `${f.name}（${fm.formName ?? ''}）` === pickPet),
    );
    if (!fam) return [];
    return fam.forms.map((fm) => (fm.formName ? `${fam.name}（${fm.formName}）` : fam.name));
  }, [catalog, pickPet]);

  const accentOf = (side: 'my' | 'enemy') => (side === 'my' ? colors.primary : colors.error);

  return (
    <div
      data-testid="manual_record_phase"
      style={{
        // 2026-10-05 桌面布局 v2（用户口径：左右调换，操作区放右）：左列=速度线(大)+已记录，
        // 右列=记录主卡+时间线提交卡；左列 1.15fr 放大速度线；stretch=底齐平；
        // 窄屏 minmax 自动单列（顺序=速度线→主卡→已记录→时间线）。
        display: 'grid',
        gridTemplateColumns: 'repeat(auto-fit, minmax(440px, 1fr))',
        alignItems: 'stretch',
        gap: spacing.md,
      }}
    >
      {/* 左列第 1 格：速度线侧卡（无则空占位保持网格序） */}
      {asideSlot ?? <div />}
      <HarmonyCard>
        <div style={{ display: 'flex', alignItems: 'baseline', justifyContent: 'space-between', marginBottom: spacing.sm }}>
          <span style={{ fontSize: 14, fontWeight: 700, color: colors.text }}>
            {t('manual_record_title')}
          </span>
          <span data-testid="manual_round_no" style={{ fontSize: 13, color: colors.textSecondary }}>
            {t('manual_record_round_title', { n: roundNo })}
          </span>
        </div>
        {/* 记录规则说明（2026-10-05 用户口径：规则要说清楚——时序 + 应对免手记） */}
        <div
          data-testid="manual_rules_note"
          style={{
            fontSize: 11,
            color: colors.textSecondary,
            background: colors.surfaceSecondary,
            borderRadius: borderRadius.md,
            padding: '6px 10px',
            marginBottom: spacing.sm,
            lineHeight: 1.7,
          }}
        >
          {t('manual_record_rules')}
        </div>
        <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
          <SideSlotBar
            sideLabel={t('self_battle_team1')}
            accent={accentOf('my')}
            pets={(mySide?.pets ?? []).map((p) => ({ name: p.name, fainted: p.fainted }))}
            currentIdx={mySide?.current_idx ?? 0}
            deaths={draft.deaths.filter((d) => d.side === 'my').map((d) => d.pet)}
            pickPet={pickSide === 'my' ? pickPet : ''}
            switchMode={switchMode && pickSide === 'my'}
            onPickSlot={(n) => pickSlot('my', n)}
          />
          <SideSlotBar
            sideLabel={t('self_battle_team2')}
            accent={accentOf('enemy')}
            pets={(enemySide?.pets ?? []).map((p) => ({ name: p.name, fainted: p.fainted }))}
            currentIdx={enemySide?.current_idx ?? 0}
            deaths={draft.deaths.filter((d) => d.side === 'enemy').map((d) => d.pet)}
            pickPet={pickSide === 'enemy' ? pickPet : ''}
            switchMode={switchMode && pickSide === 'enemy'}
            onPickSlot={(n) => pickSlot('enemy', n)}
          />
        </div>
        {/* 阵亡标记独立分区（2026-10-05 用户口径：与精灵选择区分开，防误触冲突） */}
        <div
          data-testid="manual_deaths_zone"
          style={{
            marginTop: spacing.sm,
            padding: '8px 12px',
            borderRadius: borderRadius.r10,
            border: `1px dashed ${colors.border}`,
          }}
        >
          <div style={{ fontSize: 11, fontWeight: 600, color: colors.textSecondary, marginBottom: 6 }}>
            {t('manual_record_deaths_zone')} <span style={{ fontWeight: 400 }}>{t('manual_record_deaths_hint')}</span>
          </div>
          {(['my', 'enemy'] as const).map((side) => {
            const pets = side === 'my' ? (mySide?.pets ?? []) : (enemySide?.pets ?? []);
            if (pets.length === 0) return null;
            return (
              <div key={side} style={{ display: 'flex', flexWrap: 'wrap', gap: 6, alignItems: 'center', marginBottom: side === 'my' ? 6 : 0 }}>
                <span style={{ fontSize: 10, color: accentOf(side), fontWeight: 600, width: 34 }}>
                  {side === 'my' ? t('self_battle_team1') : t('self_battle_team2')}
                </span>
                {pets.map((p) => {
                  const dead = p.fainted || draft.deaths.some((d) => d.side === side && d.pet === p.name);
                  return (
                    <button
                      key={p.name}
                      type="button"
                      data-testid={`manual_death_${p.name}`}
                      onClick={() => toggleDeath(side, p.name)}
                      style={{
                        padding: '2px 10px',
                        borderRadius: borderRadius.round,
                        border: `1px solid ${dead ? colors.error : colors.border}`,
                        background: dead ? tint(colors.error, 12) : colors.surface,
                        color: dead ? colors.error : colors.textSecondary,
                        fontSize: 11,
                        cursor: 'pointer',
                        textDecoration: dead ? 'line-through' : 'none',
                      }}
                    >
                      ☠ {p.name}
                    </button>
                  );
                })}
              </div>
            );
          })}
        </div>
        <div style={{ marginTop: spacing.sm }}>
          <SkillPoolPanel
            title={t(pickSide === 'my' ? 'manual_record_pool_my' : 'manual_record_pool_enemy', { pet: pickPet })}
            skills={poolSkills}
            switchMode={switchMode}
            onPickSkill={pickSkill}
            onToggleSwitchMode={() => setSwitchMode((v) => !v)}
            onEvolve={() => setEvolveOpen(true)}
            onResonance={() => setMagicOpen(true)}
            onSearch={() => setSearchOpen(true)}
            onSuffix={(c) => applyMarker(c)}
            canSuffix={canSuffix}
          />
        </div>
      </HarmonyCard>

      {/* 已提交摘要行（最近 30 条） */}
      {committed.length > 0 && (
        <HarmonyCard>
          <div style={{ fontSize: 12, fontWeight: 600, color: colors.text, marginBottom: 6 }}>
            {t('manual_record_history')}
          </div>
          <div style={{ display: 'flex', flexDirection: 'column', gap: 2 }}>
            {[...committed].reverse().slice(0, 30).map((c) => (
              <div key={c.round} style={{ fontSize: 11, color: colors.textSecondary }}>{c.summary}</div>
            ))}
          </div>
        </HarmonyCard>
      )}

      {/* 技能搜索浮层（全表 + 愿力冲击变体 + 自定义名兜底） */}
      <Modal open={searchOpen} onClose={() => setSearchOpen(false)} title={t('manual_record_search')} maxWidth={420}>
        <input
          data-testid="manual_search_kw"
          value={searchKw}
          onChange={(e) => setSearchKw(e.target.value)}
          placeholder={t('manual_record_search_placeholder')}
          style={{ width: '100%', padding: '6px 10px', borderRadius: borderRadius.md, border: `1px solid ${colors.border}`, background: colors.surface, color: colors.text, marginBottom: 8 }}
        />
        <div style={{ display: 'flex', flexDirection: 'column', gap: 4, maxHeight: 300, overflowY: 'auto' }}>
          {searchList.map((n) => (
            <button
              key={n}
              type="button"
              data-testid={`manual_search_${n}`}
              onClick={() => { pickSkill(n); setSearchOpen(false); }}
              style={{ padding: '6px 10px', borderRadius: borderRadius.md, border: `1px solid ${colors.border}`, background: colors.surfaceSecondary, color: colors.text, fontSize: 12, cursor: 'pointer', textAlign: 'left' }}
            >
              {n}
            </button>
          ))}
        </div>
        <div style={{ display: 'flex', gap: 6, marginTop: 8, alignItems: 'center' }}>
          <input
            data-testid="manual_custom_skill"
            value={customSkill}
            onChange={(e) => setCustomSkill(e.target.value)}
            placeholder={t('manual_record_custom_skill')}
            style={{ flex: 1, padding: '6px 10px', borderRadius: borderRadius.md, border: `1px solid ${colors.border}`, background: colors.surface, color: colors.text, fontSize: 12 }}
          />
          <button
            type="button"
            onClick={() => { if (customSkill.trim()) { pickSkill(customSkill.trim()); setCustomSkill(''); setSearchOpen(false); } }}
            style={{ padding: '6px 12px', borderRadius: borderRadius.md, border: `1px solid ${colors.borderStrong}`, background: colors.surface, color: colors.text, fontSize: 12, cursor: 'pointer' }}
          >
            {t('manual_record_custom_skill_add')}
          </button>
        </div>
      </Modal>

      {/* 进化浮层（家族全形态） */}
      <Modal open={evolveOpen} onClose={() => setEvolveOpen(false)} title={t('manual_record_op_evolve')} maxWidth={380}>
        <div style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
          {evolveForms.length === 0 && (
            <div style={{ fontSize: 12, color: colors.textTertiary }}>{t('manual_record_evolve_empty')}</div>
          )}
          {evolveForms.map((f) => (
            <button
              key={f}
              type="button"
              onClick={() => pickEvolve(f)}
              style={{ padding: '6px 10px', borderRadius: borderRadius.md, border: `1px solid ${colors.border}`, background: colors.surfaceSecondary, color: colors.text, fontSize: 12, cursor: 'pointer', textAlign: 'left' }}
            >
              {f}
            </button>
          ))}
        </div>
      </Modal>

      {/* 共鸣魔法浮层 */}
      <Modal open={magicOpen} onClose={() => setMagicOpen(false)} title={t('manual_record_op_resonance')} maxWidth={380}>
        <div style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
          {Object.values(magicNameById).length === 0 && (
            <div style={{ fontSize: 12, color: colors.textTertiary }}>{t('manual_record_magic_empty')}</div>
          )}
          {Object.entries(magicNameById).map(([id, name]) => (
            <button
              key={id}
              type="button"
              onClick={() => pickMagic(name)}
              style={{ padding: '6px 10px', borderRadius: borderRadius.md, border: `1px solid ${colors.border}`, background: colors.surfaceSecondary, color: colors.text, fontSize: 12, cursor: 'pointer', textAlign: 'left' }}
            >
              ✦ {name}
            </button>
          ))}
        </div>
      </Modal>      {/* 时间线 + 血量 + 先手3按钮 + 提交三件套（grid 第 3 格，主卡下方） */}
      <HarmonyCard>
        <div style={{ fontSize: 12, fontWeight: 600, color: colors.text, marginBottom: 6 }}>
          {t('manual_record_timeline_title')}
        </div>
        {draft.timeline.length === 0 ? (
          <div style={{ fontSize: 12, color: colors.textTertiary }}>{t('manual_record_timeline_empty')}</div>
        ) : (
          <div data-testid="manual_timeline" style={{ display: 'flex', flexDirection: 'column', gap: 2, marginBottom: 8 }}>
            {draft.timeline.map((e, i) => (
              <div key={i} style={{ fontSize: 12, color: e.side === 'my' ? colors.primary : colors.error }}>
                {e.kind === 'faint'
                  ? `☠ ${e.pet}`
                  : e.kind === 'switch'
                    ? `${e.side === 'my' ? '我' : '敌'}·${e.from ?? '?'}→${e.pet}`
                    : `${e.side === 'my' ? '我' : '敌'}·${e.pet}${e.text ? ` ${e.text}` : ''}`}
              </div>
            ))}
          </div>
        )}
        <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8, alignItems: 'center', marginBottom: 8 }}>
          <label style={{ fontSize: 12, color: colors.textSecondary, display: 'flex', alignItems: 'center', gap: 4 }}>
            {t('manual_record_my_hp')}
            <input
              data-testid="manual_my_hp"
              type="number"
              value={draft.myHp}
              onChange={(e) => setDraft((d) => ({ ...d, myHp: e.target.value }))}
              style={{ width: 70, padding: '3px 6px', borderRadius: borderRadius.r6, border: `1px solid ${colors.border}`, background: colors.surface, color: colors.text }}
            />
          </label>
          <label style={{ fontSize: 12, color: colors.textSecondary, display: 'flex', alignItems: 'center', gap: 4 }}>
            {t('manual_record_enemy_hp')}
            <input
              data-testid="manual_enemy_hp"
              type="number"
              value={draft.enemyHp}
              onChange={(e) => setDraft((d) => ({ ...d, enemyHp: e.target.value }))}
              style={{ width: 60, padding: '3px 6px', borderRadius: borderRadius.r6, border: `1px solid ${colors.border}`, background: colors.surface, color: colors.text }}
            />
            %
          </label>
          {/* 先手 3 按钮（2026-10-05 用户口径：悬浮记录窗回归，替换自由备注）——
              显式先后手直接喂速度推断（优先于点击顺序）；'不确定'=同速随机/看不清 */}
          <div data-testid="manual_first_move" style={{ display: 'flex', gap: 4, alignItems: 'center' }}>
            <span style={{ fontSize: 11, color: colors.textSecondary }}>{t('manual_record_first_move_label')}</span>
            {([
              ['my', t('manual_record_first_move_my')],
              ['enemy', t('manual_record_first_move_enemy')],
              ['unknown', t('manual_record_first_move_unknown')],
            ] as const).map(([v, label]) => {
              const active = draft.firstMove === v;
              return (
                <button
                  key={v}
                  type="button"
                  data-testid={`manual_first_move_${v}`}
                  onClick={() => setDraft((d) => ({ ...d, firstMove: d.firstMove === v ? null : v }))}
                  style={{
                    padding: '3px 8px',
                    borderRadius: borderRadius.r6,
                    border: `1px solid ${active ? colors.primary : colors.border}`,
                    background: active ? tint(colors.primary, 10) : colors.surface,
                    color: active ? colors.primary : colors.textSecondary,
                    fontSize: 11,
                    cursor: 'pointer',
                  }}
                >
                  {label}
                </button>
              );
            })}
          </div>
        </div>
        <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8 }}>
          <button
            type="button"
            data-testid="manual_commit"
            onClick={commitRound}
            disabled={!canCommit || settled}
            style={{
              padding: '6px 14px',
              borderRadius: borderRadius.md,
              border: `1px solid ${canCommit && !settled ? colors.success : colors.border}`,
              background: canCommit && !settled ? tint(colors.success, 12) : colors.surface,
              color: colors.text,
              fontSize: 13,
              fontWeight: 600,
              cursor: canCommit && !settled ? 'pointer' : 'not-allowed',
            }}
          >
            {t('manual_record_commit')}
          </button>
          <button
            type="button"
            data-testid="manual_undo_round"
            onClick={undoRound}
            disabled={settled || !canUndoRound || committed.length === 0}
            style={{
              padding: '6px 14px',
              borderRadius: borderRadius.md,
              border: `1px solid ${colors.border}`,
              background: colors.surface,
              color: colors.textSecondary,
              fontSize: 13,
              cursor: !settled && canUndoRound && committed.length > 0 ? 'pointer' : 'not-allowed',
            }}
          >
            {t('manual_record_undo_round')}
          </button>
          <button
            type="button"
            data-testid="manual_undo_one"
            onClick={undoOne}
            disabled={draftUndoRef.current.length === 0}
            style={{
              padding: '6px 14px',
              borderRadius: borderRadius.md,
              border: `1px solid ${colors.border}`,
              background: colors.surface,
              color: colors.textSecondary,
              fontSize: 13,
            }}
          >
            {t('manual_record_undo_one')}
          </button>
        </div>
        {/* 结算：真实对局结果由用户裁定（引擎 finished 只是近似投影的信号） */}
        {settled ? (
          <div data-testid="manual_settled" style={{ marginTop: 10, fontSize: 13, color: colors.success, fontWeight: 600 }}>
            {t('manual_record_settled_note')}
          </div>
        ) : (
          <div style={{ display: 'flex', gap: 8, marginTop: 10 }}>
            {(['win', 'loss', 'runaway'] as const).map((r) => (
              <button
                key={r}
                type="button"
                data-testid={`manual_settle_${r}`}
                onClick={() => onSettle(r)}
                style={{
                  padding: '6px 12px',
                  borderRadius: borderRadius.md,
                  border: `1px solid ${r === 'win' ? colors.success : r === 'loss' ? colors.error : colors.border}`,
                  background: colors.surface,
                  color: r === 'win' ? colors.success : r === 'loss' ? colors.error : colors.textSecondary,
                  fontSize: 12,
                  cursor: 'pointer',
                }}
              >
                {t(`manual_record_settle_${r}`)}
              </button>
            ))}
          </div>
        )}
      </HarmonyCard>


    </div>
  );
}
