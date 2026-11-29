/**
 * ADR-113 选秀反制·流程页（/draft）
 *
 * 四段向导：盲选 3 只（锁家族本体，同链唯一）→ ban 1（家族级，生成前；2026-10-14 验收由 2 收敛为 1）→
 * 服务端生成并揭示 AI 三只（只露身份不露配招，D3 口径）→ 反制配置 + 选首发 + 选难度 →
 * 写 MATCH_SNAP_KEY（lives/draft 元数据随快照透传）→ 复用 /ai-battle/battle 对战。
 *
 * 契约要点：
 * - lives 由服务端 modeRules 下发（L1-018：客户端透传不硬编码），写进快照两侧；
 * - draft 元数据（coreId/poolVersion/draftToken）随快照进 LocalAiBattlePage，
 *   对局结束走 /match/report-draft（draftToken 一次性）+ matchType='draft_pve' 打标；
 * - AI 三只由 draftMaterialize 按 wiki 常见配装物化（form_uid 精确解析，禁按名猜）。
 *
 * ✅ 符合 L1-003（UI 仅渲染）、L1-005（状态本页自持，无全局散落）、L2-011（复用
 *    PetSelectionDialog/draftMaterialize/既有对战链）
 */
import { useEffect, useMemo, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useNavigate } from 'react-router-dom';
import { colors, spacing, borderRadius } from '@loyshowdown/shared-ui';
import { loadPetCatalog, petAvatarUrl, type PetFamily } from '../data/petCatalog';
import { loadSkillCatalog, type SkillEntry } from '../data/skillCatalog';
import { loadTrainingReferenceCached, type TrainingReferenceData } from '../data/trainingReference';
import { seedDataSource, type ResonanceMagicData } from '../data/seedDataSource';
import { MATCH_SNAP_KEY } from '../data/aiBattleSeed';
import { useAuthStore } from '../stores/authStore';
import { useToast } from '@loyshowdown/shared-ui';
import { PetSelectionDialog } from '../components/petSelection/PetSelectionDialog';
import ResonanceMagicPicker from '../components/teamEdit/ResonanceMagicPicker';
import { DraftCounterConfigSection, type DraftPetConfig } from '../components/draft/DraftCounterConfigSection';
import { aiMagicTypeForCore, materializeDraftAiPet, resolveDraftFamily, type DraftPoolPick } from '../core/draftMaterialize';
import { draftFamilyKey, findDraftFamily, resolveReuseForm, resolveReuseTeam, reuseConfigFields } from '../core/draftReuse';
import { loadDraftTeamMemory, saveDraftTeamMemory, type DraftTeamSnapshot } from '../utils/draftTeamMemory';
import { generateDraftTeam, type DraftGenerateResponse } from '../api/draftBattle';
import { recommendAiTier, type AiTier } from '../core/aiDifficultySelector';

/** 盲选阶段的一只（家族锁定；形态在反制配置阶段可切变体） */
interface PickedEntry {
  family: PetFamily;
  formId: number;
}

type Step = 'pick' | 'ban' | 'config';

const DRAFT_TEAM_SIZE = 3;
/** 2026-10-14 用户验收反馈：2 ban 对 3v3 太多（过多小轴被 pass，AI 可选范围缩水）→ 收敛为 1 */
const DRAFT_BAN_SIZE = 1;

/** 家族链键（与玩家侧 chainKeyOf 同口径；familyId 即链键本体） */
const chainKey = (f: PetFamily): string => f.familyId || `entry:${f.id}`;

export default function DraftBattlePage() {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const { toast } = useToast();
  const account = useAuthStore((s) => s.account);

  const [step, setStep] = useState<Step>('pick');
  const [catalog, setCatalog] = useState<PetFamily[] | null>(null);
  const [skillList, setSkillList] = useState<SkillEntry[] | null>(null);
  const [trainingRef, setTrainingRef] = useState<TrainingReferenceData | null>(null);
  /** 已上线共鸣魔法列表（队伍级配置项数据源；2026-10-15 用户反馈补配置入口） */
  const [magics, setMagics] = useState<ResonanceMagicData[]>([]);
  /** 队伍共鸣魔法（道具 item_id；null = 不携带。写快照 player.magicId → 引擎 my_resonance_magic） */
  const [magicId, setMagicId] = useState<number | null>(null);

  /** 盲选槽位（固定 3 槽，null = 未选）。线上反馈修复 2026-10-14：点已填槽位 = 重开
   * 弹窗**替换**该槽——原追加语义导致改不了选，且 ban 列表被撑到 3 只触发服务端
   * `bans ≤ 2` 400（「生成失败」的根因）。 */
  const [picked, setPicked] = useState<Array<PickedEntry | null>>(() => Array(DRAFT_TEAM_SIZE).fill(null));
  const [bans, setBans] = useState<Array<PetFamily | null>>(() => Array(DRAFT_BAN_SIZE).fill(null));
  /** 选宠弹窗目标（mode + 槽位；null = 关）。携带槽位号 = 点已填槽位可替换（线上反馈修复）。 */
  const [pickerTarget, setPickerTarget] = useState<{ mode: 'pick' | 'ban'; slot: number } | null>(null);

  const [generating, setGenerating] = useState(false);
  const [draft, setDraft] = useState<DraftGenerateResponse | null>(null);
  const [configs, setConfigs] = useState<DraftPetConfig[]>([]);
  const [starter, setStarter] = useState(0);
  const [grade, setGrade] = useState<AiTier>(() => recommendAiTier());
  /** 物化失败的 AI 选秀（目录解析不到）计数——防御性展示 */
  const resolveFailRef = useRef(0);
  /** 上次成型配队（2026-10-26：一键沿用，方便反复测试同一队） */
  const [lastTeam, setLastTeam] = useState<DraftTeamSnapshot | null>(() => loadDraftTeamMemory());
  /** 已在盲选步沿用、待生成后自动带入配装的上次快照 */
  const pendingReuseRef = useRef<DraftTeamSnapshot | null>(null);

  // 目录 / 技能 / wiki 参考 / 共鸣魔法四源预载（进入即拉，后续步骤零等待）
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

  // 注意：本页所有 hook 必须位于下方早退 return 之前（ADR-061 hook 顺序防线）
  const skillMap = useMemo(() => new Map((skillList ?? []).map((s) => [s.id, s])), [skillList]);

  /** 揭示卡（只露身份：form_uid 精确解析 → 家族主形态头像 + 名字 + 属性） */
  const enemyCards = useMemo(() => {
    if (!draft || !catalog) return [];
    return draft.team.map((pick) => {
      const resolved = resolveDraftFamily(catalog, pick);
      if (!resolved) {
        return { name: pick.petName, formLabel: pick.petName, types: [], avatar: null };
      }
      const { family, form } = resolved;
      return {
        name: pick.petName,
        formLabel: form.formName ? `${form.petName}·${form.formName}` : form.petName,
        types: [form.primaryType, form.secondaryType].filter((tp): tp is string => Boolean(tp)),
        avatar: petAvatarUrl(family.name, form),
      };
    });
  }, [draft, catalog]);

  if (!catalog || !skillList) {
    return <div style={{ padding: spacing.lg, color: colors.textSecondary }}>{t('draft_loading')}</div>;
  }

  /** 盲选/替换第 slotIdx 槽（同链冲突拦截排除本槽自身——同槽换选合法）；选完即关弹窗 */
  const pickFamily = (family: PetFamily, slotIdx: number) => {
    if (picked.some((p, idx) => p != null && idx !== slotIdx && chainKey(p.family) === chainKey(family))) {
      toast(t('draft_same_chain'), 'error');
      return;
    }
    const next = [...picked];
    next[slotIdx] = { family, formId: family.mainForm.formId };
    setPicked(next);
    setPickerTarget(null);
  };

  /** ban/替换第 slotIdx 槽（重复拦截排除本槽自身） */
  const banFamily = (family: PetFamily, slotIdx: number) => {
    if (bans.some((b, idx) => b != null && idx !== slotIdx && chainKey(b) === chainKey(family))) {
      toast(t('draft_ban_duplicate'), 'error');
      return;
    }
    const next = [...bans];
    next[slotIdx] = family;
    setBans(next);
    setPickerTarget(null);
  };

  /**
   * 一键沿用上次配队（2026-10-26 用户拍板「测试同一个队伍更方便」）：
   * 盲选 3 + ban + 共鸣魔法一次填好，生成后自动带入上次配装。
   * 目录中定位不到（数据版本变动）→ 整体拒绝并提示，禁止按名猜或部分填充。
   */
  const applyReuseTeam = () => {
    if (!lastTeam) return;
    const resolved = resolveReuseTeam(lastTeam, catalog);
    if (resolved.missing.length > 0 || resolved.pets.some((p) => p == null)) {
      toast(t('draft_reuse_unavailable'), 'error');
      return;
    }
    const entries = resolved.pets.map((p) => {
      const { family, snapshot } = p!;
      return { family, formId: resolveReuseForm(family, snapshot.formId).formId };
    });
    const banFamily = lastTeam.ban
      ? findDraftFamily(catalog, lastTeam.ban.familyKey, lastTeam.ban.familyId)
      : undefined;
    setPicked(entries);
    setBans([banFamily ?? null]);
    setMagicId(lastTeam.magicId);
    pendingReuseRef.current = lastTeam;
    setStep('ban');
    toast(t('draft_reuse_applied'), 'info');
  };

  /** 生成对面阵容（登录门 + 服务端小轴池采样）→ 揭示并初始化我方默认配置 */
  const generate = async () => {
    if (!account) {
      toast(t('battle_login_required'), 'error');
      return;
    }
    setGenerating(true);
    try {
      const resp = await generateDraftTeam(bans.flatMap((b) => (b ? [b.familyId] : [])));
      if (resp.team.length !== DRAFT_TEAM_SIZE) {
        toast(t('draft_generate_failed'), 'error');
        return;
      }
      // 我方默认配置：全空起步（反制配置全开放，可一键「按常见配装填入」）；
      // 若盲选步沿用了上次配队 → 按 familyKey 带入上次配装（形态已按目录校正）。
      const initialConfigs: DraftPetConfig[] = picked.flatMap((p) =>
        p ? [{
          familyId: p.family.id,
          familyKey: chainKey(p.family),
          formId: p.formId,
          nature: null,
          ivs: undefined,
          bloodline: null,
          ballType: null,
          skills: [],
        }] : []);
      const reuse = pendingReuseRef.current;
      pendingReuseRef.current = null;
      const mergedConfigs = initialConfigs.map((cfg, i) => {
        if (!reuse) return cfg;
        const memPick = reuse.picks.find((m) => m.familyKey === cfg.familyKey);
        const family = catalog.find((f) => draftFamilyKey(f) === cfg.familyKey) ?? picked[i]?.family;
        if (!memPick || !family) return cfg;
        const fields = reuseConfigFields(memPick, family);
        return {
          ...cfg,
          formId: fields.formId,
          nature: fields.nature,
          ivs: fields.ivs,
          bloodline: fields.bloodline,
          ballType: fields.ballType,
          skills: fields.skills,
        };
      });
      setDraft(resp);
      setConfigs(mergedConfigs);
      setStarter(0);
      setStep('config');
    } catch (e) {
      const msg = (e as { response?: { data?: { error?: string } } })?.response?.data?.error;
      toast(msg === 'pool_exhausted' ? t('draft_pool_exhausted') : t('draft_generate_failed'), 'error');
    } finally {
      setGenerating(false);
    }
  };

  /** 开战：校验 → 组快照（lives/draft 透传）→ 复用本地 AI 对战页 */
  const startBattle = () => {
    if (!draft) return;
    if (configs.some((c) => c.skills.length === 0)) {
      toast(t('draft_skill_required'), 'error');
      return;
    }
    resolveFailRef.current = 0;
    const aiPets = draft.team
      .map((pick: DraftPoolPick) => {
        const pet = materializeDraftAiPet(pick, catalog, skillMap, trainingRef);
        if (!pet) resolveFailRef.current += 1;
        return pet;
      });
    if (aiPets.some((p) => !p)) {
      // 目录版本差导致解析失败：防御性拒绝开局（理论上同源不会发生）
      toast(t('draft_resolve_failed'), 'error');
      return;
    }
    const slots = picked.flatMap((p, i) =>
      p ? [{
        slotId: `draft_${i}`,
        pet: {
          familyId: p.family.id,
          name: p.family.name,
          iconUrl: null,
          formId: configs[i].formId,
          nature: configs[i].nature,
          ivs: configs[i].ivs,
          bloodline: configs[i].bloodline,
          skills: configs[i].skills,
          ballType: configs[i].ballType,
        },
      }] : []);
    // 记录本次成型配队（2026-10-26：下次进本页可一键沿用，反复测试同一队）
    const memory: DraftTeamSnapshot = {
      version: 1,
      updatedAt: Date.now(),
      picks: picked.flatMap((p, i) =>
        p ? [{
          familyKey: chainKey(p.family),
          familyId: p.family.id,
          formId: configs[i].formId,
          config: {
            nature: configs[i].nature,
            ivs: configs[i].ivs,
            bloodline: configs[i].bloodline,
            ballType: configs[i].ballType,
            skills: [...configs[i].skills],
          },
        }] : []),
      ban: bans[0] ? { familyKey: chainKey(bans[0]), familyId: bans[0].id } : null,
      magicId,
    };
    saveDraftTeamMemory(memory);
    setLastTeam(memory);
    sessionStorage.setItem(
      MATCH_SNAP_KEY,
      JSON.stringify({
        player: {
          id: 'draft',
          name: t('draft_title'),
          slots,
          // 队伍共鸣魔法（2026-10-15 用户反馈补配置入口；null = 不携带）
          magicId,
          tags: [],
          description: '',
          updatedAt: Date.now(),
        },
        ai: aiPets,
        aiSource: 'explicit',
        // ADR-113：命格与小轴元数据随快照透传（L1-018：lives 取服务端下发值）
        lives: draft.modeRules?.lives ?? undefined,
        draft: { coreId: draft.coreId, poolVersion: draft.poolVersion, draftToken: draft.draftToken },
      }),
    );
    // AI 侧共鸣魔法（2026-10-15 用户拍板「AI 侧需要带」）：按 coreId 确定性取型，
    // 经 ?aiMagic= 透传 → LocalAiBattlePage 写快照 enemy_resonance_magic。
    navigate(`/ai-battle/battle?starter=${starter}&grade=${grade}&aiMagic=${aiMagicTypeForCore(draft.coreId)}`);
  };

  const stepBadge = (key: string, active: boolean) => (
    <span key={key} style={{
      padding: '4px 12px',
      borderRadius: borderRadius.round,
      fontSize: 12,
      border: `1px solid ${active ? colors.primary : colors.border}`,
      color: active ? colors.primary : colors.textTertiary,
      fontWeight: active ? 600 : 400,
    }}>
      {t(key)}
    </span>
  );

  return (
    <div data-testid="draft_page" style={{ padding: spacing.lg, maxWidth: 720, margin: '0 auto', display: 'flex', flexDirection: 'column', gap: spacing.md }}>
      <h2 style={{ margin: 0, color: colors.text }}>{t('draft_title')}</h2>
      <div style={{ display: 'flex', gap: spacing.xs }}>
        {stepBadge('draft_step_pick', step === 'pick')}
        {stepBadge('draft_step_ban', step === 'ban')}
        {stepBadge('draft_step_config', step === 'config')}
      </div>
      {/* 一键沿用上次配队（2026-10-26）：盲选 3 + ban + 共鸣魔法 + 配装一次代入 */}
      {step === 'pick' && lastTeam && (
        <div data-testid="draft_reuse_block" style={{ display: 'flex', flexDirection: 'column', gap: 4, alignItems: 'flex-start' }}>
          <button
            type="button"
            data-testid="draft_reuse_last_team"
            onClick={applyReuseTeam}
            style={{
              padding: '10px 16px',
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
          <span style={{ fontSize: 11, color: colors.textTertiary }}>{t('draft_reuse_hint_pve')}</span>
        </div>
      )}
      {draft && (
        <div data-testid="draft_rules_badge" style={{ fontSize: 12, color: colors.textSecondary }}>
          {t('draft_rules_badge', { pets: DRAFT_TEAM_SIZE, lives: draft.modeRules?.lives ?? '?' })}
        </div>
      )}

      {/* ── 步骤 1：盲选 3 只 ── */}
      {step === 'pick' && (
        <div style={{ display: 'flex', flexDirection: 'column', gap: spacing.sm }}>
          <div style={{ color: colors.textSecondary, fontSize: 13 }}>{t('draft_pick_hint')}</div>
          <div style={{ display: 'flex', gap: spacing.sm }}>
            {Array.from({ length: DRAFT_TEAM_SIZE }, (_, i) => {
              const entry = picked[i];
              const form = entry
                ? entry.family.forms.find((f) => f.formId === entry.formId) ?? entry.family.mainForm
                : null;
              return (
                <button
                  key={i}
                  type="button"
                  data-testid={`draft_pick_slot_${i}`}
                  onClick={() => setPickerTarget({ mode: 'pick', slot: i })}
                  style={{
                    width: 96,
                    height: 112,
                    borderRadius: borderRadius.lg,
                    border: `1px ${form ? 'solid' : 'dashed'} ${colors.border}`,
                    background: colors.surface,
                    cursor: 'pointer',
                    display: 'flex',
                    flexDirection: 'column',
                    alignItems: 'center',
                    justifyContent: 'center',
                    gap: 6,
                  }}
                >
                  {form && petAvatarUrl(entry!.family.name, form) && (
                    <img src={petAvatarUrl(entry!.family.name, form)!} alt={form.petName} style={{ width: 56, height: 56, borderRadius: borderRadius.r10, objectFit: 'cover' }} />
                  )}
                  <span style={{ fontSize: 12, color: form ? colors.text : colors.textTertiary }}>
                    {form ? (form.formName ? `${form.petName}·${form.formName}` : form.petName) : t('draft_pick_slot_empty')}
                  </span>
                </button>
              );
            })}
          </div>
          <button
            type="button"
            disabled={picked.some((p) => p == null)}
            onClick={() => setStep('ban')}
            style={{
              padding: '12px 0', borderRadius: borderRadius.round, border: 'none',
              background: picked.some((p) => p == null) ? colors.border : colors.primary,
              color: '#FFFFFF', fontSize: 15, fontWeight: 600, cursor: picked.some((p) => p == null) ? 'not-allowed' : 'pointer',
            }}
          >
            {t('draft_pick_next')}
          </button>
        </div>
      )}

      {/* ── 步骤 2：ban 1 只 ── */}
      {step === 'ban' && (
        <div style={{ display: 'flex', flexDirection: 'column', gap: spacing.sm }}>
          <div style={{ color: colors.textSecondary, fontSize: 13 }}>{t('draft_ban_hint')}</div>
          <div style={{ display: 'flex', gap: spacing.sm }}>
            {Array.from({ length: DRAFT_BAN_SIZE }, (_, i) => {
              const b = bans[i];
              return (
                <button
                  key={i}
                  type="button"
                  data-testid={`draft_ban_slot_${i}`}
                  onClick={() => setPickerTarget({ mode: 'ban', slot: i })}
                  style={{
                    width: 96, height: 112, borderRadius: borderRadius.lg,
                    border: `1px ${b ? 'solid' : 'dashed'} ${b ? colors.error : colors.border}`,
                    background: colors.surface, cursor: 'pointer',
                    display: 'flex', flexDirection: 'column', alignItems: 'center', justifyContent: 'center', gap: 6,
                  }}
                >
                  {b && petAvatarUrl(b.name, b.mainForm) && (
                    <img src={petAvatarUrl(b.name, b.mainForm)!} alt={b.name} style={{ width: 56, height: 56, borderRadius: borderRadius.r10, objectFit: 'cover' }} />
                  )}
                  <span style={{ fontSize: 12, color: b ? colors.text : colors.textTertiary }}>
                    {b ? b.name : t('draft_ban_slot_empty')}
                  </span>
                </button>
              );
            })}
          </div>
          <div style={{ display: 'flex', gap: spacing.sm }}>
            <button type="button" onClick={() => setStep('pick')} style={{ padding: '12px 24px', borderRadius: borderRadius.round, border: `1px solid ${colors.border}`, background: 'transparent', color: colors.text, cursor: 'pointer' }}>
              {t('draft_back')}
            </button>
            <button
              type="button"
              disabled={bans.some((b) => b == null) || generating}
              onClick={() => void generate()}
              style={{
                flex: 1, padding: '12px 0', borderRadius: borderRadius.round, border: 'none',
                background: bans.some((b) => b == null) || generating ? colors.border : colors.primary,
                color: '#FFFFFF', fontSize: 15, fontWeight: 600,
                cursor: bans.some((b) => b == null) || generating ? 'not-allowed' : 'pointer',
              }}
            >
              {generating ? t('draft_generating') : t('draft_generate')}
            </button>
          </div>
        </div>
      )}

      {/* ── 步骤 3：揭示 + 反制配置 + 首发与难度 ── */}
      {step === 'config' && draft && (
        <div style={{ display: 'flex', flexDirection: 'column', gap: spacing.md }}>
          <DraftCounterConfigSection
            configs={configs}
            families={picked.flatMap((p) => (p ? [p.family] : []))}
            skillMap={skillMap}
            trainingRef={trainingRef}
            onConfigChange={(i, next) => setConfigs((prev) => prev.map((c, idx) => (idx === i ? next : c)))}
            onFormChange={(i, formId) =>
              setConfigs((prev) => prev.map((c, idx) => (idx === i ? { ...c, formId, skills: [] } : c)))
            }
            onNotify={(msg) => toast(msg, 'error')}
            enemyCards={enemyCards}
          />

          {/* 队伍共鸣魔法（队伍级配置，2026-10-15 用户反馈补配置入口；此前写死 null）
              → 快照 player.magicId → LocalAiBattlePage my_resonance_magic（引擎按类型初始化） */}
          <div style={{ display: 'flex', alignItems: 'center', gap: spacing.sm }}>
            <span style={{ fontSize: 13, color: colors.textSecondary }}>{t('draft_team_magic')}</span>
            <ResonanceMagicPicker magics={magics} value={magicId} onChange={setMagicId} />
          </div>

          {/* 首发选择 */}
          <div style={{ display: 'flex', alignItems: 'center', gap: spacing.sm }}>
            <span style={{ fontSize: 13, color: colors.textSecondary }}>{t('draft_starter')}</span>
            {picked.flatMap((p, i) => {
              if (!p) return [];
              const form = p.family.forms.find((f) => f.formId === configs[i].formId) ?? p.family.mainForm;
              const active = starter === i;
              return [
                <button
                  key={i}
                  type="button"
                  onClick={() => setStarter(i)}
                  aria-pressed={active}
                  style={{
                    width: 56, height: 56, borderRadius: borderRadius.md,
                    border: `2px solid ${active ? colors.primary : colors.border}`,
                    background: colors.surface, cursor: 'pointer', overflow: 'hidden', padding: 0,
                  }}
                >
                  {petAvatarUrl(p.family.name, form) && (
                    <img src={petAvatarUrl(p.family.name, form)!} alt={form.petName} style={{ width: '100%', height: '100%', objectFit: 'cover' }} />
                  )}
                </button>,
              ];
            })}
          </div>

          {/* 难度三档（开局前一次性选定，ADR-054 口径） */}
          <div style={{ display: 'flex', alignItems: 'center', gap: spacing.sm }}>
            <span style={{ fontSize: 13, color: colors.textSecondary }}>{t('draft_difficulty')}</span>
            {(['Free', 'Standard', 'Elite'] as const).map((g) => (
              <button
                key={g}
                type="button"
                onClick={() => setGrade(g)}
                aria-pressed={grade === g}
                style={{
                  padding: '6px 14px', borderRadius: borderRadius.round,
                  border: `1px solid ${grade === g ? colors.primary : colors.border}`,
                  background: grade === g ? colors.primary : 'transparent',
                  color: grade === g ? '#FFFFFF' : colors.textSecondary,
                  cursor: 'pointer', fontSize: 13,
                }}
              >
                {g === 'Free' ? t('local_ai_battle_grade_free') : g === 'Standard' ? t('local_ai_battle_grade_standard') : t('local_ai_battle_grade_elite')}
              </button>
            ))}
          </div>

          <button
            type="button"
            data-testid="draft_start_battle"
            onClick={startBattle}
            style={{ padding: '14px 0', borderRadius: borderRadius.round, border: 'none', background: colors.primary, color: colors.onPrimary, fontSize: 16, fontWeight: 600, cursor: 'pointer' }}
          >
            {t('draft_start_battle')}
          </button>
        </div>
      )}

      {/* 盲选 / ban 共用选宠弹窗 */}
      {pickerTarget !== null && (
        <PetSelectionDialog
          open
          families={catalog}
          onPick={(f) =>
            pickerTarget.mode === 'ban'
              ? banFamily(f, pickerTarget.slot)
              : pickFamily(f, pickerTarget.slot)
          }
          onClose={() => setPickerTarget(null)}
          titleKey={pickerTarget.mode === 'ban' ? 'draft_ban_pick_title' : 'draft_pick_pick_title'}
          searchPlaceholderKey="pet_picker_search_placeholder"
          emptyKey="draft_pick_empty"
          countKey="draft_pick_count"
          clearTypesKey="draft_pick_clear_types"
          testId={pickerTarget.mode === 'ban' ? 'draft_ban_picker' : 'draft_pick_picker'}
        />
      )}
    </div>
  );
}
