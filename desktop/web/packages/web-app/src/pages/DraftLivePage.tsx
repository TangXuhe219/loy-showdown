/**
 * 3v3 选秀征召页（真人匹配局；2026-10-15 二次拍板流程）。
 *
 * 流程（规划 §4）：R1/R2/R3 分轮**同步**盲选（双方同时提交，交齐才同步揭示）→
 * ban 段（R2 后）同步提交 → **配装段双盲**（技能/性格/个体/咕噜球/共鸣魔法只对
 * 自己可见）→ 征召完成「亮队伍不亮首发」→ 移交既有在线对战页（首发各自选定、
 * 对局内揭晓）。
 *
 * 当前实际实现效果：
 * - 轮询 `GET /match/draft/state`（1.5s）+ 秒级倒计时展示；服务端权威计时，
 *   超时服务端自动兜底（本页只展示）；
 * - 提交 `POST /match/draft/action`（pick/ban/config 每阶段一次）；
 * - 配装段临近截止**自动提交当前配置**（teamToServerSpec 空技能自动撞击兜底，
 *   保证可战）；正常用户可随时手动提交；
 * - 完成后 `markDraftBattleTransfer()` 标 draft_pvp → `/online-battle`。
 *
 * ✅ 符合 L1-003（UI 仅渲染）、L1-005（状态本页自持）、L2-011（复用
 *    PetSelectionDialog / DraftCounterConfigSection / ResonanceMagicPicker /
 *    teamToServerSpec 单点转换）
 */
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useNavigate } from 'react-router-dom';
import { colors, spacing, borderRadius, typography, useToast } from '@loyshowdown/shared-ui';
import { loadPetCatalog, petAvatarUrl, type PetFamily } from '../data/petCatalog';
import { loadSkillCatalog, type SkillEntry } from '../data/skillCatalog';
import { loadTrainingReferenceCached, type TrainingReferenceData } from '../data/trainingReference';
import { seedDataSource, type ResonanceMagicData } from '../data/seedDataSource';
import { PetSelectionDialog } from '../components/petSelection/PetSelectionDialog';
import { DraftCounterConfigSection, type DraftPetConfig } from '../components/draft/DraftCounterConfigSection';
import ResonanceMagicPicker from '../components/teamEdit/ResonanceMagicPicker';
import { teamToServerSpec } from '../core/teamToServerSpec';
import { readyPetsFromTeam } from '../core/readyPetSynthesis';
import { getDraftState, postDraftAction, type DraftPickDto, type DraftStateDto } from '../api/draftRoom';
import { useOnlineBattleStore } from '../stores/onlineBattleStore';
import { markDraftBattleTransfer } from '../data/battleKindMarker';
import { findDraftFamily, isReuseFamilyLegal, resolveReuseTeam, reuseConfigFields } from '../core/draftReuse';
import { resolveDraftFamily } from '../core/draftMaterialize';
import { loadDraftTeamMemory, saveDraftTeamMemory, type DraftTeamSnapshot } from '../utils/draftTeamMemory';

const POLL_MS = 1500;

export default function DraftLivePage() {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const { toast } = useToast();
  const roomId = useOnlineBattleStore((s) => s.roomId);
  const setReadyPets = useOnlineBattleStore((s) => s.setReadyPets);

  const [state, setState] = useState<DraftStateDto | null>(null);
  const [catalog, setCatalog] = useState<PetFamily[] | null>(null);
  const [skillList, setSkillList] = useState<SkillEntry[] | null>(null);
  const [trainingRef, setTrainingRef] = useState<TrainingReferenceData | null>(null);
  const [magics, setMagics] = useState<ResonanceMagicData[]>([]);
  const [configs, setConfigs] = useState<DraftPetConfig[]>([]);
  const [magicId, setMagicId] = useState<number | null>(null);
  const [pickerMode, setPickerMode] = useState<'pick' | 'ban' | null>(null);
  const [busy, setBusy] = useState(false);
  const [now, setNow] = useState(() => Date.now());
  const autoSubmitRef = useRef(false);
  /** 上次成型配队（2026-10-26：一键沿用，房间测试同一队更省事） */
  const [lastTeam, setLastTeam] = useState<DraftTeamSnapshot | null>(() => loadDraftTeamMemory());
  /** 正在自动沿用的计划（null = 未启用；阶段推进时逐轮提交记住的选人/ban） */
  const reusePlanRef = useRef<DraftTeamSnapshot | null>(null);
  /** 「沿用中」展示态（ref 不触发渲染，横幅/取消按钮需要 state） */
  const [reuseActive, setReuseActive] = useState(false);
  /** 防重入：自动提交进行中不重复发起 */
  const reuseInFlightRef = useRef(false);

  // 数据预载（目录/技能/参考/共鸣魔法）
  useEffect(() => {
    let cancelled = false;
    void (async () => {
      const [families, skills, ref, magicsResp] = await Promise.all([
        loadPetCatalog(),
        loadSkillCatalog(),
        loadTrainingReferenceCached(),
        seedDataSource.loadResonanceMagics().catch(() => ({ resonance_magics: [] as ResonanceMagicData[] })),
      ]);
      if (cancelled) return;
      setCatalog(families);
      setSkillList(skills);
      setTrainingRef(ref);
      setMagics(magicsResp.resonance_magics ?? []);
    })();
    return () => {
      cancelled = true;
    };
  }, []);

  // 轮询征召状态（服务端权威；刷新即恢复——状态在服务端）。
  useEffect(() => {
    if (!roomId) return;
    let stopped = false;
    const tick = async () => {
      try {
        const s = await getDraftState(roomId);
        if (!stopped) setState(s);
      } catch {
        // 网络抖动：下一轮重试
      }
    };
    void tick();
    const id = setInterval(() => void tick(), POLL_MS);
    return () => {
      stopped = true;
      clearInterval(id);
    };
  }, [roomId]);

  // 秒级倒计时展示用时钟。
  useEffect(() => {
    const id = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(id);
  }, []);

  // 配装段：首次进入时按我方征召身份初始化空配置卡（名字须与征召一致，防偷换）。
  const configPhaseStartedRef = useRef(false);
  useEffect(() => {
    if (!state || state.phase !== 'config' || configPhaseStartedRef.current || !catalog) return;
    configPhaseStartedRef.current = true;
    setConfigs((prev) =>
      prev.length > 0
        ? prev
        : state.your_picks.map((p) => {
            const family = catalog.find((f) => f.name === p.name || f.forms.some((fo) => fo.petName === p.name));
            return {
              familyId: family?.id ?? 0,
              familyKey: p.familyId,
              formId: family?.mainForm.formId ?? 0,
              nature: null,
              ivs: undefined,
              bloodline: null,
              ballType: null,
              skills: [],
            } satisfies DraftPetConfig;
          }),
    );
  }, [state, catalog]);

  /** 提交选人/ban（身份三字段直达服务端揭示卡）；返回是否成功（自动沿用据此决定是否继续） */
  const submitPickLike = useCallback(
    async (kind: 'pick' | 'ban', pick?: DraftPickDto): Promise<boolean> => {
      if (!roomId || busy) return false;
      setBusy(true);
      try {
        await postDraftAction({
          roomId,
          kind,
          formUid: pick?.formUid,
          name: pick?.name,
          familyId: pick?.familyId,
        });
        const s = await getDraftState(roomId);
        setState(s);
        return true;
      } catch (e) {
        const msg = (e as { response?: { data?: { error?: string } } })?.response?.data?.error ?? 'unknown';
        toast(t('draft_live_error', { msg }), 'error');
        return false;
      } finally {
        setBusy(false);
        setPickerMode(null);
      }
    },
    [roomId, busy, t, toast],
  );

  /** 配装提交（teamToServerSpec 单点转换；名字=征召身份，服务端逐名校对） */
  const submitConfig = useCallback(
    async (fromAuto: boolean) => {
      if (!roomId || !catalog || busy) return;
      if (state?.your_config_submitted) return;
      setBusy(true);
      try {
        const slots = state!.your_picks.map((p, i) => {
          const cfg = configs[i];
          const family = catalog.find((f) => f.name === p.name || f.forms.some((fo) => fo.petName === p.name));
          const form = family?.forms.find((f) => f.formId === cfg?.formId) ?? family?.mainForm;
          return {
            slotId: `draft_${i}`,
            pet: {
              familyId: family?.id ?? 0,
              name: form?.petName ?? p.name,
              iconUrl: null,
              formId: cfg?.formId ?? form?.formId ?? 0,
              nature: cfg?.nature ?? null,
              ivs: cfg?.ivs,
              bloodline: cfg?.bloodline ?? null,
              skills: cfg?.skills ?? [],
              ballType: cfg?.ballType ?? null,
            },
          };
        });
        const team = {
          id: 'draft_live',
          name: t('draft_live_title'),
          slots,
          magicId,
          tags: [],
          description: '',
          updatedAt: Date.now(),
        } as never;
        const spec = teamToServerSpec(team, catalog as never, new Map((skillList ?? []).map((s) => [s.id, s])) as never);
        // 共鸣魔法（队伍级；teamToServerSpec MVP 未上传——此处补上双盲配装口径）。
        (spec as { resonance_magic: string | null }).resonance_magic =
          magicId != null ? magics.find((m) => m.item_id === magicId)?.name ?? null : null;
        await postDraftAction({ roomId, kind: 'config', team: spec });
        // 记忆成型配队（2026-10-26）：仅「3 只都配了技能」的完整配置入库；
        // 临近截止自动补交的裸配不覆盖上次好配队。
        if (configs.length === state!.your_picks.length && configs.every((c) => c.skills.length > 0)) {
          const snapshot: DraftTeamSnapshot = {
            version: 1,
            updatedAt: Date.now(),
            picks: state!.your_picks.map((p, i) => {
              const cfg = configs[i];
              const family = catalog.find((f) => f.name === p.name || f.forms.some((fo) => fo.petName === p.name));
              return {
                familyKey: p.familyId,
                familyId: family?.id,
                formId: cfg.formId || family?.mainForm.formId,
                config: {
                  nature: cfg.nature,
                  ivs: cfg.ivs,
                  bloodline: cfg.bloodline,
                  ballType: cfg.ballType,
                  skills: [...cfg.skills],
                },
              };
            }),
            ban: state!.your_ban ? { familyKey: state!.your_ban } : null,
            magicId,
          };
          saveDraftTeamMemory(snapshot);
          setLastTeam(snapshot);
        }
        const s = await getDraftState(roomId);
        setState(s);
        if (fromAuto) toast(t('draft_live_auto_submit'), 'info');
      } catch (e) {
        const msg = (e as { response?: { data?: { error?: string } } })?.response?.data?.error ?? 'unknown';
        if (!fromAuto) toast(t('draft_live_error', { msg }), 'error');
      } finally {
        setBusy(false);
      }
    },
    [roomId, catalog, configs, magicId, magics, skillList, state, busy, t, toast],
  );

  // 配装段临近截止自动提交（防超时裸配；服务端超时兜底仍在）。
  useEffect(() => {
    if (!state || state.phase !== 'config' || state.you_submitted || autoSubmitRef.current) return;
    const remain = state.deadline_ms - Date.now();
    const fireIn = Math.max(2_000, remain - 8_000);
    const id = setTimeout(() => {
      autoSubmitRef.current = true;
      void submitConfig(true);
    }, fireIn);
    return () => clearTimeout(id);
  }, [state, submitConfig]);

  /** 配装段：把上次配装按 familyKey 带入当前 3 只（只填不交，交给玩家复核） */
  const applyReuseConfigs = useCallback(
    (plan: DraftTeamSnapshot) => {
      if (!state || !catalog) return;
      setConfigs((prev) =>
        state.your_picks.map((p, i) => {
          const family = catalog.find((f) => f.name === p.name || f.forms.some((fo) => fo.petName === p.name));
          const memPick = plan.picks.find((m) => m.familyKey === p.familyId);
          const base: DraftPetConfig = prev[i] ?? {
            familyId: family?.id ?? 0,
            familyKey: p.familyId,
            formId: family?.mainForm.formId ?? 0,
            nature: null,
            ivs: undefined,
            bloodline: null,
            ballType: null,
            skills: [],
          };
          if (!memPick || !family) return { ...base, familyKey: p.familyId };
          const fields = reuseConfigFields(memPick, family);
          return {
            ...base,
            familyId: family.id,
            familyKey: p.familyId,
            formId: fields.formId,
            nature: fields.nature,
            ivs: fields.ivs,
            bloodline: fields.bloodline,
            ballType: fields.ballType,
            skills: fields.skills,
          };
        }),
      );
      setMagicId(plan.magicId);
      toast(t('draft_reuse_applied'), 'info');
    },
    [state, catalog, t, toast],
  );

  /**
   * 推进一步「沿用上次配队」：
   * - 选人/ban 阶段 → 自动提交记住的目标（服务端仍按当前合法集校验）；
   * - 配装阶段 → 一次带入配装并结束沿用（不自动提交，留给玩家复核）。
   * 目标已被 ban/被选走 → 停止沿用并提示，交回手动选择。
   */
  const submitReuse = useCallback(async () => {
    const plan = reusePlanRef.current;
    if (!plan || !state || !catalog || busy || reuseInFlightRef.current) return;
    if (state.you_submitted || state.phase === 'done') return;
    if (state.phase === 'config') {
      applyReuseConfigs(plan);
      reusePlanRef.current = null;
      setReuseActive(false);
      return;
    }
    const isBan = state.phase === 'ban';
    const target = isBan ? plan.ban : plan.picks[state.your_picks.length];
    const family = target ? findDraftFamily(catalog, target.familyKey, target.familyId) : undefined;
    if (!target || !family || !isReuseFamilyLegal(isBan ? 'ban' : 'pick', target.familyKey, state)) {
      toast(t('draft_reuse_conflict', { name: family?.mainForm.petName ?? target?.familyKey ?? '' }), 'error');
      reusePlanRef.current = null;
      setReuseActive(false);
      return;
    }
    reuseInFlightRef.current = true;
    try {
      const pick: DraftPickDto = {
        familyId: target.familyKey,
        formUid: family.mainForm.formUid ?? '',
        name: family.mainForm.petName,
      };
      const ok = await submitPickLike(isBan ? 'ban' : 'pick', pick);
      if (!ok) {
        reusePlanRef.current = null;
        setReuseActive(false);
      }
    } finally {
      reuseInFlightRef.current = false;
    }
  }, [state, catalog, busy, applyReuseConfigs, submitPickLike, t, toast]);

  /** 沿用入口：目录定位不到任一记忆家族 → 整体拒绝（禁止部分填充） */
  const startReuse = () => {
    if (!lastTeam || !catalog) return;
    const resolved = resolveReuseTeam(lastTeam, catalog);
    if (resolved.missing.length > 0) {
      toast(t('draft_reuse_unavailable'), 'error');
      return;
    }
    reusePlanRef.current = lastTeam;
    setReuseActive(true);
    void submitReuse();
  };

  const cancelReuse = () => {
    reusePlanRef.current = null;
    setReuseActive(false);
  };

  // 阶段推进后自动继续沿用（you_submitted 等待对方期间只挂起，不重复提交）。
  useEffect(() => {
    if (!reusePlanRef.current) return;
    void submitReuse();
  }, [state, submitReuse]);

  const skillMap = useMemo(() => new Map((skillList ?? []).map((s) => [s.id, s])), [skillList]);
  const myFamilies = useMemo(() => {
    if (!catalog || !state) return [];
    return state.your_picks
      .map((p) => catalog.find((f) => f.name === p.name || f.forms.some((fo) => fo.petName === p.name)))
      .filter((f): f is PetFamily => Boolean(f));
  }, [catalog, state]);

  /** 选人候选：剔除被 ban 链与己方已选链（同链唯一）；ban 候选：剔除双方已出场链。 */
  const pickerFamilies = useMemo(() => {
    if (!catalog || !state) return [];
    const banned = new Set([state.your_ban, state.opponent_ban].filter(Boolean) as string[]);
    const mine = new Set(state.your_picks.map((p) => p.familyId));
    const taken = new Set([...mine, ...state.opponent_picks.map((p) => p.familyId)]);
    return catalog.filter((f) => {
      const key = f.familyId || `entry:${f.id}`;
      return pickerMode === 'ban' ? !banned.has(key) && !taken.has(key) : !banned.has(key) && !mine.has(key);
    });
  }, [catalog, state, pickerMode]);

  if (!roomId) {
    return <div style={{ padding: spacing.lg, color: colors.textSecondary }}>{t('draft_live_loading')}</div>;
  }
  if (!catalog || !skillList || !state) {
    return <div style={{ padding: spacing.lg, color: colors.textSecondary }}>{t('draft_live_loading')}</div>;
  }

  const secLeft = Math.max(0, Math.round((state.deadline_ms - now) / 1000));
  const phaseLabel: Record<DraftStateDto['phase'], string> = {
    pick1: t('draft_live_phase_pick1'),
    pick2: t('draft_live_phase_pick2'),
    ban: t('draft_live_phase_ban'),
    pick3: t('draft_live_phase_pick3'),
    config: t('draft_live_phase_config'),
    done: t('draft_live_phase_done'),
  };

  const pickCard = (p: DraftPickDto, key: string) => (
    <div key={key} style={{
      display: 'flex', alignItems: 'center', gap: 8, padding: '8px 10px',
      borderRadius: borderRadius.md, border: `1px solid ${colors.border}`, background: colors.surface,
    }}>
      <span style={{ fontSize: 13, color: colors.text, fontWeight: 500 }}>{p.name}</span>
    </div>
  );

  return (
    <div data-testid="draft_live_page" style={{ padding: spacing.lg, maxWidth: 860, margin: '0 auto', display: 'flex', flexDirection: 'column', gap: spacing.md }}>
      <h2 style={{ margin: 0, color: colors.text }}>{t('draft_live_title')}</h2>
      <div data-testid="draft_live_phase_bar" style={{ display: 'flex', gap: spacing.xs, alignItems: 'center', flexWrap: 'wrap' }}>
        {(['pick1', 'pick2', 'ban', 'pick3', 'config', 'done'] as const).map((k) => (
          <span key={k} style={{
            padding: '3px 10px', borderRadius: borderRadius.round, fontSize: 12,
            border: `1px solid ${state.phase === k ? colors.primary : colors.border}`,
            color: state.phase === k ? colors.primary : colors.textTertiary,
            fontWeight: state.phase === k ? 600 : 400,
          }}>{phaseLabel[k]}</span>
        ))}
        <span data-testid="draft_live_countdown" style={{ marginLeft: 'auto', fontSize: 13, color: secLeft <= 5 ? colors.error : colors.textSecondary }}>
          {t('draft_live_countdown', { sec: secLeft })}
        </span>
      </div>

      {/* 沿用上次配队（2026-10-26）：选人/ban 逐轮自动提交，配装段一次带入后交玩家复核 */}
      {reuseActive ? (
        <div
          data-testid="draft_reuse_active"
          style={{
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            gap: spacing.sm,
            padding: `${spacing.sm} ${spacing.md}`,
            borderRadius: borderRadius.md,
            border: `1px solid ${colors.primary}`,
            background: colors.primarySoft,
            ...typography.bodySmall,
            color: colors.primary,
          }}
        >
          <span>{t('draft_reuse_active', { n: state.your_picks.length })}</span>
          <button
            type="button"
            data-testid="draft_reuse_cancel"
            onClick={cancelReuse}
            style={{ padding: '3px 10px', borderRadius: borderRadius.round, border: `1px solid ${colors.primary}`, background: 'transparent', color: colors.primary, cursor: 'pointer', fontSize: 12 }}
          >
            {t('draft_reuse_cancel')}
          </button>
        </div>
      ) : (
        lastTeam && state.phase !== 'done' && !state.you_submitted && (
          <div style={{ display: 'flex', flexDirection: 'column', gap: 4, alignItems: 'flex-start' }}>
            <button
              type="button"
              data-testid="draft_reuse_last_team"
              onClick={startReuse}
              style={{
                padding: '8px 16px',
                borderRadius: borderRadius.round,
                border: `1px solid ${colors.primary}`,
                background: colors.primarySoft,
                color: colors.primary,
                cursor: 'pointer',
                fontSize: 13,
                fontWeight: 600,
              }}
            >
              {t('draft_reuse_last_team')}
            </button>
            <span style={{ fontSize: 11, color: colors.textTertiary }}>{t('draft_reuse_hint_pvp')}</span>
          </div>
        )
      )}

      <div style={{ display: 'flex', gap: spacing.md, flexWrap: 'wrap' }}>
        <div style={{ flex: 1, minWidth: 260 }}>
          <div style={{ fontSize: 13, color: colors.textSecondary, marginBottom: spacing.xs }}>{t('draft_live_pick_mine')}</div>
          <div style={{ display: 'flex', flexDirection: 'column', gap: spacing.xs }}>
            {state.your_picks.map((p, i) => pickCard(p, `mine_${i}`))}
            {state.your_ban && (
              <div style={{ fontSize: 12, color: colors.error }}>{t('draft_live_banned', { name: state.your_ban })}</div>
            )}
          </div>
        </div>
        <div style={{ flex: 1, minWidth: 260 }}>
          <div style={{ fontSize: 13, color: colors.textSecondary, marginBottom: spacing.xs }}>{t('draft_live_pick_enemy')}</div>
          <div style={{ display: 'flex', flexDirection: 'column', gap: spacing.xs }}>
            {state.opponent_picks.map((p, i) => pickCard(p, `opp_${i}`))}
            {state.opponent_ban && (
              <div style={{ fontSize: 12, color: colors.error }}>{t('draft_live_banned', { name: state.opponent_ban })}</div>
            )}
            {!state.opponent_picks.length && !state.opponent_ban && (
              <div style={{ fontSize: 12, color: colors.textTertiary }}>{t('draft_live_waiting')}</div>
            )}
          </div>
        </div>
      </div>

      {/* 当前阶段动作 */}
      {state.phase !== 'done' && state.phase !== 'config' && (
        <div style={{ display: 'flex', alignItems: 'center', gap: spacing.sm }}>
          {state.you_submitted ? (
            <span data-testid="draft_live_waiting" style={{ fontSize: 13, color: colors.textSecondary }}>
              {t('draft_live_submitted')} · {t('draft_live_waiting')}
            </span>
          ) : (
            <button
              type="button"
              data-testid="draft_live_action"
              disabled={busy}
              onClick={() => setPickerMode(state.phase === 'ban' ? 'ban' : 'pick')}
              style={{
                padding: '12px 24px', borderRadius: borderRadius.round, border: 'none',
                background: colors.primary, color: colors.onPrimary, fontSize: 15, fontWeight: 600, cursor: 'pointer',
              }}
            >
              {state.phase === 'ban'
                ? t('draft_live_action_ban')
                : t('draft_live_action_pick', { n: state.your_picks.length + 1 })}
            </button>
          )}
          <span style={{ fontSize: 12, color: colors.textTertiary }}>
            {state.phase === 'ban' ? t('draft_live_ban_hint') : t('draft_live_pick_hint')}
          </span>
        </div>
      )}

      {/* 配装段（双盲） */}
      {state.phase === 'config' && (
        <div style={{ display: 'flex', flexDirection: 'column', gap: spacing.md }}>
          <div style={{ fontSize: 12, color: colors.textTertiary }}>{t('draft_live_config_blind')}</div>
          <div style={{ display: 'flex', alignItems: 'center', gap: spacing.sm }}>
            <span style={{ fontSize: 13, color: colors.textSecondary }}>{t('draft_live_team_magic')}</span>
            <ResonanceMagicPicker magics={magics} value={magicId} onChange={setMagicId} />
          </div>
          <DraftCounterConfigSection
            configs={configs}
            families={myFamilies}
            skillMap={skillMap}
            trainingRef={trainingRef}
            onConfigChange={(i, next) => setConfigs((prev) => prev.map((c, idx) => (idx === i ? next : c)))}
            onFormChange={(i, formId) =>
              setConfigs((prev) => prev.map((c, idx) => (idx === i ? { ...c, formId, skills: [] } : c)))
            }
            onNotify={(msg) => toast(msg, 'error')}
            enemyCards={state.opponent_picks.map((p) => {
              // 形态级揭示（CORR-RECOG-003）：DraftPickDto.formUid 精确解析 → 形态名 +
              // 属性 + 形态头像（与 DraftBattlePage 揭示卡同口径）；目录缺席/未命中
              // → 维持旧降级（仅名字、无属性无头像，不猜）。
              const resolved = catalog ? resolveDraftFamily(catalog, { formUid: p.formUid, confId: 0 }) : null;
              if (!resolved) return { name: p.name, formLabel: p.name, types: [], avatar: null };
              const { family, form } = resolved;
              return {
                name: p.name,
                formLabel: form.formName ? `${form.petName}·${form.formName}` : form.petName,
                types: [form.primaryType, form.secondaryType].filter((tp): tp is string => Boolean(tp)),
                avatar: petAvatarUrl(family.name, form),
              };
            })}
          />
          {state.you_submitted ? (
            <span style={{ fontSize: 13, color: colors.textSecondary }}>{t('draft_live_submitted')} · {t('draft_live_waiting')}</span>
          ) : (
            <>
              <button
                type="button"
                data-testid="draft_live_config_submit"
                disabled={busy}
                onClick={() => void submitConfig(false)}
                style={{ padding: '14px 0', borderRadius: borderRadius.round, border: 'none', background: colors.primary, color: colors.onPrimary, fontSize: 16, fontWeight: 600, cursor: 'pointer' }}
              >
                {t('draft_live_action_config_submit')}
              </button>
              <div style={{ fontSize: 11, color: colors.textTertiary }}>{t('draft_live_auto_submit')}</div>
            </>
          )}
        </div>
      )}

      {/* 征召完成：亮队伍不亮首发 → 进入对战（首发确认卡数据 = 我方 3 只终配置） */}
      {state.phase === 'done' && (
        <button
          type="button"
          data-testid="draft_live_enter_battle"
          onClick={() => {
            // 我方出战精灵入 store（对战页首发确认 + 详情卡数据源）；名字=征召身份。
            if (catalog) {
              const slots = state.your_picks.map((p, i) => {
                const cfg = configs[i];
                const family = catalog.find((f) => f.name === p.name || f.forms.some((fo) => fo.petName === p.name));
                const form = family?.forms.find((f) => f.formId === cfg?.formId) ?? family?.mainForm;
                return {
                  slotId: `draft_${i}`,
                  pet: {
                    familyId: family?.id ?? 0,
                    name: form?.petName ?? p.name,
                    iconUrl: null,
                    formId: cfg?.formId ?? form?.formId ?? 0,
                    nature: cfg?.nature ?? null,
                    ivs: cfg?.ivs,
                    bloodline: cfg?.bloodline ?? null,
                    skills: cfg?.skills ?? [],
                    ballType: cfg?.ballType ?? null,
                  },
                };
              });
              const team = {
                id: 'draft_live', name: t('draft_live_title'), slots, magicId,
                tags: [], description: '', updatedAt: Date.now(),
              } as never;
              // 2026-10-30 修复：旧调用把 catalog（数组）误传 formMap（Map）形参位，
              // 首个非空槽 formMap.get 即 TypeError →「进入对战」无响应卡死本页。
              // 现按签名传 (catalog, formMap, skillMap)，formMap 现场构建（目录已就绪）。
              const readyFormMap = new Map<number, PetFamily['forms'][number]>();
              catalog.forEach((fam) => fam.forms.forEach((f) => readyFormMap.set(f.formId, f)));
              setReadyPets(readyPetsFromTeam(team, catalog, readyFormMap, skillMap));
              // ADR-493 P5：选秀现场配队无真实队伍 id / 队卡 ⇒ 清空冻结快照（不落假队卡）
              useOnlineBattleStore.getState().setMyTeamCard(null, null);
            }
            markDraftBattleTransfer();
            navigate('/online-battle');
          }}
          style={{ padding: '14px 0', borderRadius: borderRadius.round, border: 'none', background: colors.primary, color: colors.onPrimary, fontSize: 16, fontWeight: 600, cursor: 'pointer' }}
        >
          {t('draft_live_enter_battle')}
        </button>
      )}

      {/* 选人 / ban 弹窗（候选集已按规则过滤） */}
      {pickerMode && (
        <PetSelectionDialog
          open
          families={pickerFamilies}
          onPick={(f) => {
            const key = f.familyId || `entry:${f.id}`;
            void submitPickLike(pickerMode === 'ban' ? 'ban' : 'pick', {
              formUid: f.mainForm.formUid ?? '',
              name: f.mainForm.petName,
              familyId: key,
            });
          }}
          onClose={() => setPickerMode(null)}
          titleKey={pickerMode === 'ban' ? 'draft_ban_pick_title' : 'draft_pick_pick_title'}
          searchPlaceholderKey="pet_picker_search_placeholder"
          emptyKey="draft_pick_empty"
          countKey="draft_pick_count"
          clearTypesKey="draft_pick_clear_types"
          testId="draft_live_picker"
        />
      )}
    </div>
  );
}
