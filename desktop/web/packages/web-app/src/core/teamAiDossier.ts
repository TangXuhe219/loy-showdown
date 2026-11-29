/**
 * 队伍 AI 的上下文单源（ADR-368 P6 · 定位 C：可执行参谋）。
 *
 * 只做「把引擎已经算出的队伍事实压成 LLM 可读的紧凑档案」：
 * - 6 只完整配置（性格/个体/血脉/技能/特性）——最细粒度建议的前提；
 * - 引擎结论（原型/核心包/知识/战术画像/能耗/威胁/计划）；
 * - 引擎建议（id/before/after/理由）——AI 可直接选；也可自由提 patch，
 *   但必须经 `validateAiPatch` + 引擎 `evaluate_patch` 复算才会展示。
 *
 * 不读原始帧/截图/OCR（L1-020）；数值全部来自引擎，LLM 只做选择与解释。
 */
import type {
  LineupAnalysis,
  LineupAnalysisInput,
  LineupPatch,
  LineupPetInput,
  Optimization,
  PatchEvaluation,
  ProjectionStats,
} from '../wasm/lineupAnalysis';
import { slotFingerprint } from './lineupAnalysisInput';

export interface AiPick {
  id: string;
  why: string;
}

export interface AiPatchProposal {
  /** 原始 patch 形状（尚未通过 validateAiPatch）。 */
  patch: Record<string, unknown>;
  why: string;
}

export interface ParsedAiAnswer {
  narrative: string;
  picks: AiPick[];
  patches: AiPatchProposal[];
  /** 模型给出但不在引擎建议里的 pick 数（评测/提示用）。 */
  rejectedPicks: number;
}

/** 紧凑队伍档案：服务端 60k 字符上限内，保留可决策事实，丢掉重复/低信息字段。 */
export function buildTeamAiDossier(analysis: LineupAnalysis, team: LineupPetInput[]): string {
  const pets = team
    .filter((p) => p.form_uid || p.pet_name)
    .map((p) => ({
      slot: p.slot,
      pet: p.pet_name,
      types: p.types,
      nature: p.nature?.name ?? null,
      ivs: p.ivs ?? null,
      bloodline: p.bloodline ?? null,
      trait: p.trait_name ?? null,
      skills: p.skills.map((s) => ({
        name: s.name,
        cost: s.cost,
        category: s.category,
        power: s.power,
      })),
    }));

  const optimizations = analysis.optimizations.map((o) => ({
    id: o.id,
    category: o.category,
    slot: o.slot,
    pet: o.pet,
    before: o.before,
    after: o.after,
    expected_gain: o.expected_gain,
    reasons: o.reasons.map((r) => r.text).slice(0, 3),
  }));

  const t = analysis.tactical;
  const tactical = t
    ? {
        pressure: t.pressure.map((p) => ({ kind: p.kind, label: p.label, score: p.score, evidence: p.evidence })),
        roles: t.roles,
        effective_bst: {
          team_raw: t.effective_bst.team_raw,
          team_effective: t.effective_bst.team_effective,
        },
        meta_stance: t.meta_stance,
        wish_power: {
          resonance: t.wish_power.resonance ?? null,
          active: t.wish_power.active,
          covered_types: t.wish_power.covered_types,
          exchanges: t.wish_power.exchanges,
          notes: t.wish_power.notes,
        },
      }
    : null;

  const payload = {
    analysis_id: analysis.analysis_id,
    engine_rev: analysis.engine_rev,
    team: pets,
    summary: analysis.summary,
    packages: analysis.packages,
    playbooks: analysis.playbooks,
    tactical,
    energy: analysis.profile.energy,
    optimizations,
    threats: analysis.threats.slice(0, 10),
    plan: analysis.plan,
    matchup: analysis.matchup
      ? {
          lead_candidates: analysis.matchup.lead_candidates,
          our_lead_answers: analysis.matchup.our_lead_answers,
          enemy_handling: analysis.matchup.enemy_handling,
          notes: analysis.matchup.notes,
        }
      : null,
    data_quality: analysis.data_quality,
  };
  return JSON.stringify(payload, null, 2);
}

/** 从模型回答中提取 picks/patches 代码块；正文里对应块会被移除。 */
export function parseAiAnswer(text: string, validIds: Set<string>): ParsedAiAnswer {
  if (!text.trim()) return { narrative: '', picks: [], patches: [], rejectedPicks: 0 };
  const fences = [...text.matchAll(/```(?:json)?\s*([\s\S]*?)```/gi)];
  for (let i = fences.length - 1; i >= 0; i -= 1) {
    const raw = fences[i][1]?.trim();
    if (!raw) continue;
    let parsed: unknown;
    try {
      parsed = JSON.parse(raw);
    } catch {
      continue;
    }
    const record = parsed as { picks?: unknown; patches?: unknown };
    const pickList = Array.isArray(record?.picks) ? (record.picks as unknown[]) : null;
    const patchList = Array.isArray(record?.patches) ? (record.patches as unknown[]) : null;
    if (!pickList && !patchList) continue;

    const seen = new Set<string>();
    const picks: AiPick[] = [];
    let rejectedPicks = 0;
    for (const item of pickList ?? []) {
      const id = typeof (item as { id?: unknown })?.id === 'string' ? (item as { id: string }).id : '';
      if (!id || !validIds.has(id)) {
        rejectedPicks += 1;
        continue;
      }
      if (seen.has(id)) continue;
      seen.add(id);
      const why = typeof (item as { why?: unknown })?.why === 'string' ? (item as { why: string }).why : '';
      picks.push({ id, why: why.trim().slice(0, 240) });
      if (picks.length >= 3) break;
    }

    const patches: AiPatchProposal[] = [];
    const seenPatch = new Set<string>();
    for (const item of patchList ?? []) {
      const obj = item as { patch?: unknown; why?: unknown };
      const patch = (obj?.patch && typeof obj.patch === 'object' ? obj.patch : item) as Record<string, unknown>;
      if (!patch || typeof patch !== 'object') continue;
      const key = JSON.stringify(patch);
      if (seenPatch.has(key)) continue;
      seenPatch.add(key);
      const why = typeof obj?.why === 'string' ? obj.why : '';
      patches.push({ patch, why: why.trim().slice(0, 240) });
      if (patches.length >= 3) break;
    }

    const range = fences[i];
    const start = range.index ?? 0;
    const end = start + range[0].length;
    const narrative = `${text.slice(0, start)}${text.slice(end)}`.trim();
    return { narrative, picks, patches, rejectedPicks };
  }
  return { narrative: text.trim(), picks: [], patches: [], rejectedPicks: 0 };
}

const IV_KEYS = new Set(['hp', 'attack', 'magic_attack', 'defense', 'magic_defense', 'speed']);

/** 校验 AI 自由 patch：只允许改现有精灵的字段（换精灵仍走引擎建议 picks）。 */
export function validateAiPatch(
  raw: Record<string, unknown>,
  input: LineupAnalysisInput,
): { patch: LineupPatch } | { error: string } {
  const kind = typeof raw.kind === 'string' ? raw.kind : '';
  const slot = typeof raw.slot === 'number' && Number.isInteger(raw.slot) ? raw.slot : -1;
  if (!['set_nature', 'set_ivs', 'set_bloodline', 'set_skill'].includes(kind)) {
    return { error: `不支持的 patch 类型：${kind || '空'}` };
  }
  const pet = input.team.find((p) => p.slot === slot);
  if (!pet || (!pet.form_uid && !pet.pet_name)) return { error: `槽位 ${slot + 1} 不在分析输入中` };

  if (kind === 'set_nature') {
    const name = typeof raw.nature_name === 'string' ? raw.nature_name.trim() : '';
    if (!name) return { error: '性格名为空' };
    return { patch: { kind: 'set_nature', slot, nature_name: name } };
  }
  if (kind === 'set_ivs') {
    const rawIvs = raw.ivs;
    if (!rawIvs || typeof rawIvs !== 'object' || Array.isArray(rawIvs)) return { error: '个体格式错误' };
    const entries = Object.entries(rawIvs as Record<string, unknown>);
    if (entries.length === 0 || entries.length > 3) return { error: '个体必须 1~3 项' };
    const ivs: Record<string, number> = {};
    for (const [key, value] of entries) {
      if (!IV_KEYS.has(key)) return { error: `未知个体项：${key}` };
      const n = typeof value === 'number' ? value : Number(value);
      if (!Number.isInteger(n) || !(n === 0 || (n >= 7 && n <= 10))) {
        return { error: `个体 ${key}=${String(value)} 不合法（0 或 7~10）` };
      }
      if (n > 0) ivs[key] = n;
    }
    if (Object.keys(ivs).length === 0) return { error: '个体不能全 0' };
    return { patch: { kind: 'set_ivs', slot, ivs } };
  }
  if (kind === 'set_bloodline') {
    const b = raw.bloodline as { kind?: unknown; type_name?: unknown } | undefined;
    const bkind = typeof b?.kind === 'string' ? b.kind : '';
    if (bkind !== 'type' && bkind !== 'leader') return { error: '血脉 kind 必须是 type/leader' };
    const typeName = typeof b?.type_name === 'string' ? b.type_name.trim() : '';
    if (bkind === 'type' && !typeName) return { error: 'type 血脉缺 type_name' };
    const available = (pet.available_bloodlines ?? []).some(
      (x) => x.kind === bkind && (bkind !== 'type' || x.type_name === typeName),
    );
    if (!available) return { error: `该精灵没有可选血脉：${bkind}${typeName ? `:${typeName}` : ''}` };
    return {
      patch: {
        kind: 'set_bloodline',
        slot,
        bloodline: { kind: bkind, type_name: bkind === 'type' ? typeName : null },
      },
    };
  }
  // set_skill
  const index = typeof raw.index === 'number' && Number.isInteger(raw.index) ? raw.index : -1;
  const skillName = typeof raw.skill_name === 'string' ? raw.skill_name.trim() : '';
  if (index < 0 || index > 3) return { error: `技能槽 ${index + 1} 越界` };
  if (!skillName) return { error: '技能名为空' };
  const learnable = (pet.learnable_skills ?? []).some((s) => s.name === skillName);
  if (!learnable) return { error: `技能不在该精灵学习面：${skillName}` };
  return { patch: { kind: 'set_skill', slot, index, skill_name: skillName } };
}

function ivText(ivs: Record<string, number> | null | undefined): string {
  if (!ivs) return '未加点';
  const parts = Object.entries(ivs)
    .filter(([, v]) => v > 0)
    .map(([k, v]) => `${k} ${v}`);
  return parts.length > 0 ? parts.join(' / ') : '未加点';
}

/** 把已通过引擎复算的 AI patch 包装成既有 Optimization（应用走同一管线）。 */
export function aiPatchToOptimization(
  patch: LineupPatch,
  why: string,
  input: LineupAnalysisInput,
  evaluation: { before?: ProjectionStats; after?: ProjectionStats },
): Optimization | null {
  const pet = input.team.find((p) => p.slot === patch.slot);
  if (!pet) return null;
  const categoryMap: Record<string, Optimization['category']> = {
    set_nature: 'nature',
    set_ivs: 'iv',
    set_bloodline: 'bloodline',
    set_skill: 'skill',
  };
  const category = categoryMap[patch.kind];
  if (!category) return null;
  let before = '';
  let after = '';
  let field: string = patch.kind;
  if (patch.kind === 'set_nature') {
    before = pet.nature?.name ?? '—';
    after = patch.nature_name;
  } else if (patch.kind === 'set_ivs') {
    before = ivText(pet.ivs as Record<string, number> | undefined);
    after = ivText(patch.ivs);
  } else if (patch.kind === 'set_bloodline') {
    const fmt = (b: { kind: string; type_name?: string | null } | null | undefined) =>
      b ? `${b.kind}${b.type_name ? `:${b.type_name}` : ''}` : 'none';
    before = fmt(pet.bloodline);
    after = fmt(patch.bloodline);
  } else if (patch.kind === 'set_skill') {
    field = `skill.${patch.index}`;
    before = pet.skills[patch.index]?.name ?? '—';
    after = patch.skill_name;
  }
  const gain = evaluation.before && evaluation.after
    ? `威胁应答 ${evaluation.before.threat_answers}→${evaluation.after.threat_answers}；克制覆盖 ${evaluation.before.coverage_count}→${evaluation.after.coverage_count}`
    : '引擎复算通过';
  return {
    id: `ai-${patch.kind}-${patch.slot}-${patch.kind === 'set_skill' ? patch.index : ''}`,
    category,
    slot: patch.slot,
    pet: pet.pet_name,
    field,
    before,
    after,
    patch,
    reasons: [{ kind: 'ai_patch', text: why || 'AI 提案（引擎复算通过）', numbers: [] }],
    expected_gain: gain,
    confidence: 0.5,
    source: 'llm',
    depends_on: [],
    fingerprint: slotFingerprint(pet),
  };
}

export interface TeamAiEvaluation {
  narrative: string;
  picks: AiPick[];
  patches: Array<{ patch: LineupPatch; why: string; evaluation: PatchEvaluation }>;
  rejectedPicks: number;
  rejectedPatches: number;
}

/**
 * 队伍 AI 回答的机械评测（组件与评测集共用）：
 * - picks 只认引擎建议 id；
 * - patches 先 validateAiPatch，再交调用方注入的引擎 evaluate_patch；
 * - 只保留 accepted && improved，非法/负收益计数。
 */
export function evaluateTeamAiAnswer(
  answer: string,
  analysis: LineupAnalysis,
  input: LineupAnalysisInput | null,
  evaluatePatch: (input: LineupAnalysisInput, patch: LineupPatch) => PatchEvaluation | null,
): TeamAiEvaluation {
  const parsed = parseAiAnswer(answer, new Set(analysis.optimizations.map((o) => o.id)));
  const patches: TeamAiEvaluation['patches'] = [];
  let rejectedPatches = 0;
  if (!input) {
    rejectedPatches = parsed.patches.length;
  } else {
    for (const proposal of parsed.patches) {
      const valid = validateAiPatch(proposal.patch, input);
      if ('error' in valid) {
        rejectedPatches += 1;
        continue;
      }
      const evaluation = evaluatePatch(input, valid.patch);
      if (!evaluation || !evaluation.accepted || !evaluation.improved) {
        rejectedPatches += 1;
        continue;
      }
      patches.push({ patch: valid.patch, why: proposal.why, evaluation });
    }
  }
  return {
    narrative: parsed.narrative,
    picks: parsed.picks,
    patches,
    rejectedPicks: parsed.rejectedPicks,
    rejectedPatches,
  };
}

/** 按 id 把 picks 映射回引擎建议（非法 id 已在解析时剔除）。 */
export function resolveAiPicks(
  picks: AiPick[],
  optimizations: Optimization[],
): Array<{ opt: Optimization; why: string }> {
  const byId = new Map(optimizations.map((o) => [o.id, o]));
  return picks.flatMap((p) => {
    const opt = byId.get(p.id);
    return opt ? [{ opt, why: p.why }] : [];
  });
}
