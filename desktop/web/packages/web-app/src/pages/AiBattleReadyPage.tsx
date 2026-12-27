/**
 * AI 对战首发确认页（人人匹配 UI 集 · 共用整页；ADR-053 AD-4）
 *
 * - 视觉与在线匹配 / 自建房间**完全同页**（`BattleReadyStage`）：顶栏（我方框 / 分段占位 /
 *   敌方框（AI 标识）/ 退出）+ 双方 6 槽位 + 中央详情区 + 底栏（切换朝向 + 确认首发）。
 *   原「页标题 + 单网格 + 确认」的简化形态按 ADR-053 收敛（该形态与左右互搏 starter 同形）。
 * - 数据：匹配页写入的快照（`MATCH_SNAP_KEY`）→ 我方走 `readyPetsFromTeam` 合成（六维/技能/
 *   特性/血脉，口径同在线）；敌方取快照 AI 队伍（仅 name/type，详情入口不提供）。
 * - 快照缺失（直接访问本页）→ 回退图鉴种子队伍（PLAYER_PET_IDS）。
 * - AI 模式无对手等待，**不渲染倒计时**（对齐参考端 AI 首发页无确认协议语义）。
 * ✅ 符合 L1-003、L1-016、L2-011、ADR-053
 */
import { useEffect, useMemo, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import { colors, spacing, typography, borderRadius } from '@loyshowdown/shared-ui';
import { loadPetCatalog, petAvatarUrl, type PetFamily } from '../data/petCatalog';
import { loadSkillCatalog, type SkillEntry } from '../data/skillCatalog';
// AI 档位（开局前一次性选择；对战页不再挂选择器 —— ADR-054 连带口径）
import { recommendAiTier, type AiTier } from '../core/aiDifficultySelector';
import { MATCH_SNAP_KEY, PLAYER_PET_IDS } from '../data/aiBattleSeed';
import { readyPetsFromTeam } from '../core/readyPetSynthesis';
import type { ReadyPet } from '../stores/onlineBattleStore';
import { useAuthStore } from '../stores/authStore';
import type { Team } from '../data/teamStore';
import BattleReadyStage from '../components/battle/BattleReadyStage';
import InfoPanel from '../components/battle/InfoPanel';

/** 快照里敌方（AI）队伍的最小字段（generateRandomAiTeam 产物） */
interface AiSnapPet {
  name?: string;
  types?: string[];
}

/** AI 对战首发确认页（整页） */
export default function AiBattleReadyPage() {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const account = useAuthStore((s) => s.account);
  const player = useAuthStore((s) => s.player);
  const myPlayerName = player?.nickname || account?.username || t('online_battle_fallback_player');
  const [catalog, setCatalog] = useState<PetFamily[]>([]);
  const [skillMap, setSkillMap] = useState<Map<number, SkillEntry>>(new Map());
  const [playerTeam, setPlayerTeam] = useState<Team | null>(null);
  const [aiPets, setAiPets] = useState<AiSnapPet[]>([]);
  const [starterIndex, setStarterIndex] = useState(0);
  const [detailIndex, setDetailIndex] = useState<number | null>(null);
  /** AI 难度档位（开局前选定一次；改档不重开本局，重开请退出重进） */
  const [aiGrade, setAiGrade] = useState<AiTier>(() => recommendAiTier());
  /** AI 共鸣魔法（ADR-108 P1-1：开局前选定，经路由 `?aiMagic=` 透传
   * 到对战页写入快照 `enemy_resonance_magic`，引擎按类型初始化敌方剩余次数）。
   * 2026-10-15 用户拍板「AI 侧需要带共鸣魔法」：默认随机带三型之一（仍可手动改/清空；
   * 随机源用 crypto（WebView2 可用），无安全语义但不留弱随机告警）。 */
  const [aiMagic, setAiMagic] = useState<'' | 'photosynthesis_heal' | 'willpower_enhance' | 'evolution_power'>(() => {
    const idx = crypto.getRandomValues(new Uint8Array(1))[0] % 3;
    return (['photosynthesis_heal', 'willpower_enhance', 'evolution_power'] as const)[idx];
  });

  useEffect(() => {
    let cancelled = false;
    Promise.all([loadPetCatalog(), loadSkillCatalog()])
      .then(([pets, skills]) => {
        if (cancelled) return;
        setCatalog(pets);
        setSkillMap(new Map(skills.map((s) => [s.id, s])));
      })
      .catch(() => {});
    // 读取匹配页快照（玩家真实队伍 + AI 随机队伍）；无快照 → 回退种子队伍
    try {
      const raw = sessionStorage.getItem(MATCH_SNAP_KEY);
      if (raw) {
        const snap = JSON.parse(raw) as { player?: Team; ai?: AiSnapPet[] };
        if (snap.player) setPlayerTeam(snap.player);
        if (Array.isArray(snap.ai)) setAiPets(snap.ai);
      }
    } catch {
      // 忽略：快照损坏时按无快照处理
    }
    return () => {
      cancelled = true;
    };
  }, []);

  /** 我方出战（快照真实队伍 → 合成层补六维/技能/特性/血脉；无快照回退图鉴种子） */
  const myPets: ReadyPet[] = useMemo(() => {
    const formMap = new Map<number, PetFamily['forms'][number]>();
    catalog.forEach((fam) => fam.forms.forEach((f) => formMap.set(f.formId, f)));
    if (playerTeam) {
      const synthesized = readyPetsFromTeam(playerTeam, catalog, formMap, skillMap);
      if (synthesized.length > 0) return synthesized;
    }
    // 回退：图鉴种子队伍（头像级信息，无六维）
    return PLAYER_PET_IDS.map((id) => {
      const fam = catalog.find((f) => f.id === id);
      if (!fam) return null;
      return {
        id: `seed-${fam.id}`,
        name: fam.name,
        iconUrl: petAvatarUrl(fam.name, fam.mainForm) ?? null,
        types: [fam.mainForm.primaryType, fam.mainForm.secondaryType].filter((x): x is string => Boolean(x)),
      } as ReadyPet;
    }).filter((p): p is ReadyPet => Boolean(p));
  }, [catalog, skillMap, playerTeam]);

  /** 敌方（AI）预览：name/type + 形态级身份（generateRandomAiTeam 恒取家族主形态，
   * 按名反查唯一确定 ⇒ 形态名/形态头像可解析；目录未载 → 维持旧降级仅 name/type。
   * 详情入口仍不提供（与在线对手预览同口径）。） */
  const enemyPets: ReadyPet[] = useMemo(
    () =>
      aiPets.map((p, i) => {
        const fam = p.name ? catalog.find((f) => f.name === p.name) : undefined;
        const form = fam?.mainForm;
        return {
          id: `ai-${i}`,
          name: p.name ?? t('ready_unknown_pet'),
          formName: form?.formName || null,
          iconUrl: form ? petAvatarUrl(form.petName, form) : null,
          types: (p.types ?? []).filter(Boolean),
        };
      }),
    [aiPets, catalog, t],
  );

  /** 中央详情区：选中槽位 → InfoPanel（六分区，与在线/对战页同一组件） */
  const detailPet = detailIndex != null ? myPets[detailIndex] : undefined;
  const detail = detailPet ? (
    <InfoPanel
      pet={{
        id: detailPet.id,
        name: detailPet.name,
        types: detailPet.types,
        hp: detailPet.stats?.hp ?? 0,
        maxHp: detailPet.stats?.hp ?? 0,
        energy: 0,
        energyCap: null,
        speed: detailPet.stats?.speed ?? 0,
        traitName: detailPet.traitName ?? null,
        fainted: false,
        statusEffects: [],
        statBuffs: [],
        skills: detailPet.skills ?? [],
        stats: detailPet.stats,
        bloodlineType: detailPet.bloodlineType ?? null,
        bloodlineElement: detailPet.bloodlineElement ?? null,
      }}
      isEnemy={false}
    />
  ) : undefined;

  /** 确认首发：进入本地 AI 对战页（首发索引 + 选定档位透传；进入后不可再改档） */
  const confirmStarter = () =>
    navigate(`/ai-battle/battle?starter=${starterIndex}&grade=${aiGrade}${aiMagic ? `&aiMagic=${aiMagic}` : ''}`);

  return (
    <div style={{ padding: spacing.xl }}>
      <div style={{ ...typography.bodySmall, color: colors.textSecondary, marginBottom: spacing.sm }}>{t('online_battle_ready_select_starter')}</div>
      <BattleReadyStage
        myPets={myPets}
        enemyPets={enemyPets}
        selectedIndex={starterIndex}
        onSelectIndex={setStarterIndex}
        onShowDetail={(i) => setDetailIndex((prev) => (prev === i ? null : i))}
        myConfirmed={false}
        enemyConfirmed={false}
        myPlayerName={myPlayerName}
        enemyPlayerName={t('local_ai_battle_ai_opponent')}
        isAiOpponent
        onExit={() => navigate('/')}
        onConfirm={confirmStarter}
        detail={detail}
        extraTop={
          /* AI 难度：**开局前一次性选择**（选定后进入对局即锁定，对战页不再提供改档入口） */
          <div
            data-testid="ai_grade_selector"
            style={{ display: 'flex', alignItems: 'center', gap: spacing.sm, flexWrap: 'wrap', padding: `${spacing.sm} 12px`, borderRadius: borderRadius.r10, background: colors.surfaceSecondary, border: `1px solid ${colors.border}` }}
          >
            <span style={{ fontSize: 12, color: colors.textSecondary }}>{t('local_ai_battle_grade_label')}</span>
            {(['Free', 'Standard', 'Elite'] as AiTier[]).map((g) => {
              const active = g === aiGrade;
              const label = g === 'Free' ? t('local_ai_battle_grade_free') : g === 'Standard' ? t('local_ai_battle_grade_standard') : t('local_ai_battle_grade_elite');
              return (
                <button
                  key={g}
                  data-testid={`ai_grade_${g.toLowerCase()}`}
                  onClick={() => setAiGrade(g)}
                  style={{
                    padding: '4px 14px',
                    borderRadius: borderRadius.round,
                    fontSize: 12,
                    fontWeight: 600,
                    cursor: 'pointer',
                    border: `1px solid ${active ? colors.primary : colors.border}`,
                    background: active ? colors.primary : colors.surface,
                    color: active ? '#fff' : colors.textSecondary,
                  }}
                >
                  {label}
                </button>
              );
            })}
            <span data-testid="ai_grade_locked_hint" style={{ fontSize: 11, color: colors.textTertiary }}>
              {t('ai_ready_grade_locked_hint')}
            </span>
          </div>
        }
        extraSecondary={
          /* AI 共鸣魔法（ADR-108 P1-1）：开局前选定；不携带 = 现状行为（AI 永不开共鸣） */
          <div
            data-testid="ai_magic_selector"
            style={{ display: 'flex', alignItems: 'center', gap: spacing.sm, flexWrap: 'wrap', padding: `${spacing.sm} 12px`, borderRadius: borderRadius.r10, background: colors.surfaceSecondary, border: `1px solid ${colors.border}` }}
          >
            <span style={{ fontSize: 12, color: colors.textSecondary }}>{t('local_ai_battle_ai_magic_label')}</span>
            {([
              ['', t('local_ai_battle_ai_magic_none')],
              ['photosynthesis_heal', t('local_ai_battle_ai_magic_photosynthesis')],
              ['willpower_enhance', t('local_ai_battle_ai_magic_wish')],
              ['evolution_power', t('local_ai_battle_ai_magic_evolution')],
            ] as Array<[typeof aiMagic, string]>).map(([value, label]) => {
              const active = value === aiMagic;
              return (
                <button
                  key={value || 'none'}
                  data-testid={`ai_magic_${value || 'none'}`}
                  onClick={() => setAiMagic(value)}
                  style={{
                    padding: '4px 14px',
                    borderRadius: borderRadius.round,
                    fontSize: 12,
                    fontWeight: 600,
                    cursor: 'pointer',
                    border: `1px solid ${active ? colors.primary : colors.border}`,
                    background: active ? colors.primary : colors.surface,
                    color: active ? '#fff' : colors.textSecondary,
                  }}
                >
                  {label}
                </button>
              );
            })}
          </div>
        }
      />
    </div>
  );
}
