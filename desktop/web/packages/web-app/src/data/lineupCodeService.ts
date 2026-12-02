/**
 * 阵容码导入/导出服务（对齐 Flutter lineup_code_provider.ts · 网页版）
 *
 * 导入：decodeLineupCode → 映射补丁重写 game id → 反查图鉴形态 → 组装 Web 队伍槽位；
 *       未命中按备注名兜底静默修复（对齐 Flutter defaultFormByName/skillByName），未知/错误映射
 *       静默上报 /api/mapping/report（fire-and-forget，对齐 Android MappingDetector，管理端「映射修复上报」页消费）。
 * 导出：Web 队伍槽位 → 反查 game_base_conf_id / game_skill_id → encodeLineupCode。
 *
 * 数据映射（数据源差异说明）：
 * - baseConfId ↔ pet_forms.game_base_conf_id（pets.json 已含该字段）
 * - skillId ↔ skills.game_skill_id（skills.json 已含该字段，SkillEntry.gameSkillId 已映射）
 * - 性格：阵容码 natureId（原始性格）+ posAttr/negAttr（道具修正 ±属性，分别覆盖）
 *   → resolveEffectiveNatureId 反查实际性格 ID → Web 槽位性格「名字 主+ 副-」完整名
 * - 个体值：阵容码 natureData 段为 PERCENT 属性枚举（79-84；与 pos/neg 段的非
 *   PERCENT 1-6 是两个编码空间）→ 加点项填 60
 *
 * ✅ 符合 L1-001（纯逻辑层）、L1-002（数据层收口）、L1-003（无 UI）
 */
import i18n from '../i18n';
import { getTypeName } from '@loyshowdown/shared-ui';
import { seedDataSource } from './seedDataSource';
import { canonicalSkillGameId } from './skillNameFixes';
import { loadPetCatalog, petAvatarUrl, type PetFamily, type PetFormEntry } from '../data/petCatalog';
import { loadSkillCatalog, type SkillEntry } from '../data/skillCatalog';
import type { Team, TeamSlot, TeamSlotPet, SlotIvs, IvStat } from '../data/teamStore';
import {
  decodeLineupCode,
  encodeLineupCode,
  NATURE_ID_TO_MODIFIER,
  NATURE_ID_TO_NAME,
  STAT_TO_NON_PERCENT_ATTR,
  STAT_TO_PERCENT_ATTR,
  PERCENT_ATTR_TO_STAT,
  resolveEffectiveNatureId,
  MAGIC_ID_TO_NAME,
  bloodIdToBloodline,
  bloodlineToBloodId,
  isRandomPet,
  randomPetRandomType,
  RANDOM_PET_BASE,
  ELEMENT_TO_GAME_UNIT_TYPE,
  RANDOM_SKILL_GAME_ID,
  hashLineupCode,
  parsePetCommentEntries,
  parseSkillNamesFromComment,
  LineupCodecUnavailableError,
  type DecodedPetInfo,
} from '../core/lineupCodeCore';
import { reportMapping } from '../api/mappingReport';
import {
  submitMappingCorrectionWithId,
  submitMappingVerifies,
  type MappingCorrection,
  type MappingVerifyItem,
} from '../api/mappingCorrections';
import {
  correctionConflictOf,
  getCounterSkillView,
  resolveCorrectedPet,
  resolveCorrectedSkill,
  resolveMappedGamePetId,
  resolveMappedGameSkillId,
} from '../lib/battlePatch';

/** 单槽解析来源（ADR-066 D8：自愈覆盖率与误配率可观测，不再只靠端到端人工判断） */
export type LineupResolutionSource = 'random' | 'id_exact' | 'corrected' | 'remark_fallback' | 'missing';

/** 解析来源行（`petIndex` = 普通精灵序号；`slotIndex` 仅技能槽有值） */
export interface LineupResolution {
  petIndex: number;
  slotIndex: number | null;
  source: LineupResolutionSource;
  /**
   * 形态级自愈改判（2026-10-14）：解析到的形态与技能面证据不一致，
   * 已在同名候选形态中按技能池覆盖择优切换（见 [`refineFormBySkillCoverage`]）。
   */
  formRematched?: boolean;
}

/**
 * 冲突询问项（ADR-066 D4）：**不阻断导入**，落在既有导入警告弹窗内成行（三选一：
 * 保持映射 / 采用备注 / 手动指定）。
 *
 * - `conflict`：我的 personal 票与现行生效映射**目标不同**（D1 明确「不静默取一方」）；
 * - `mismatch`：映射命中但备注名指向本地库中**存在的另一个**目标（错配候选）。
 */
export interface LineupImportAsk {
  kind: 'conflict' | 'mismatch';
  correctionType: 'pet' | 'skill';
  gameId: number;
  petIndex: number;
  slotIndex: number | null;
  /** 备注期望名（mismatch 用）。 */
  remarkName: string | null;
  /** 现行生效映射名。 */
  effectiveName: string | null;
  /** 现行生效映射目标 uid（「保持映射」落票用；权威库业务键）。 */
  effectiveUid: string | null;
  /** 备注期望名的本地目标 uid（「采用备注」落票用；mismatch 且备注名在库时必有值）。 */
  remarkUid?: string | null;
  /** 我的票目标名（conflict 用）。 */
  mineName?: string | null;
  /** 我的票目标 uid（conflict 用）。 */
  mineUid?: string | null;
  /** 展示用精灵名。 */
  petName?: string | null;
}

/**
 * 解码槽位视图（2026-09-28）：按解码顺序逐槽一项（含缺失/随机占位）。
 * 缺失精灵 `name`/`iconUrl` 为 null（UI 显「?」占位）；技能槽名数组未知槽为 null、
 * 码内空槽为 ''（UI 区分「未识别?」与「未携带—」）。
 */
export interface LineupImportSlotView {
  kind: 'pet' | 'random' | 'missing_pet';
  name: string | null;
  iconUrl: string | null;
  /** 技能槽名视图（正常精灵 = 逐槽一名；缺失/随机槽 = []） */
  skills: Array<string | null>;
  /** kind='missing_pet' 时 = 该槽在 `missingPets` 中的下标（修正行反查用） */
  missingIdx?: number;
}

/** 阵容码导入结果 */
export interface LineupImportResult {
  /** 导入成功的普通精灵配置（与 Web TeamSlotPet 对齐，含性格完整名） */
  pets: TeamSlotPet[];
  /**
   * 随机精灵槽位（保持解码顺序位置；randomType 英文枚举名或 null=不指定）。
   * 随机位不绑定具体精灵，由游戏每局随机抽取。
   */
  randomSlots: Array<{ randomType: string | null }>;
  /** 共鸣魔法枚举名（photosynthesisHeal / willpowerEnhance / evolutionPower） */
  resonanceMagic: string | null;
  /** 导入警告（未匹配的精灵/技能等） */
  warnings: string[];
  /**
   * 结构化缺失·精灵（ADR-057）：未命中任何映射且无法兜底的 game id，
   * 供导入警告 Modal 生成「手动补选」入口（补选保存后上报映射更正）。
   * petIndex = **解码槽位号**（= `slotViews` 下标 = 落槽后 `team.slots` 下标，2026-09-28
   * 语义统一：缺失精灵占槽保持解码顺序，修正行按「第 N 位」定位落槽）。
   */
  missingPets: Array<{ petIndex: number; gameId: number }>;
  /**
   * 结构化缺失·技能（ADR-057）：petIndex 同上（解码槽位号）；slotIndex = 该技能在解码
   * 4 槽中的位次；gameSkillId 保留原文供补选后上报 game_id → 所选目标。
   */
  missingSkills: Array<{ petIndex: number; slotIndex: number; gameId: number; petName?: string }>;
  /**
   * 解码槽位视图（2026-09-28）：按解码顺序逐槽一项，与 `team.slots` 落槽位次一一对齐；
   * 导入警告 Modal 的上下文展示单一真相源（6 头像队列 + 未识别精灵「?」占位 +
   * 每精灵 4 技能槽名顺序），玩家据「位置 + 已知技能上下文」判断未知 id 对应目标。
   */
  slotViews: LineupImportSlotView[];
  /** 阵容码短哈希（DJB2；手动补选上报映射更正时携带，服务端追溯用） */
  lineupHash: string;
  /**
   * ADR-066 D4 冲突/错配询问项（保持映射 / 采用备注 / 手动指定）；**不阻断导入**。
   * 旧调用方忽略该字段即可（可选消费）。
   */
  asks: LineupImportAsk[];
  /** ADR-066 D8 每槽解析来源（可观测：命中映射 / 校正层 / 按名兜底 / 缺失）。 */
  resolutions: LineupResolution[];
  /**
   * ADR-066 D1/D2 本次导入**自动落的票**（`remark_exact`：id 未命中 + 备注名精确命中本地库）。
   *
   * 提交为 fire-and-forget（不等服务端行 id）；「撤销本次映射上报」按
   * `(correction_type, game_id)` 键寻址（`revokeMappingCorrections(ids, keys)`）。
   */
  autoVoteKeys: Array<{ correction_type: 'pet' | 'skill'; game_id: number }>;
}

/** 阵容码导出结果 */
export interface LineupExportResult {
  /** 纯阵容码（不含注释） */
  code: string;
  /** 完整格式（含队伍名、魔法、精灵注释、使用说明），可直接粘贴游戏导入 */
  formattedCode: string;
  /** 导出警告（未找到游戏 ID 的槽位等） */
  warnings: string[];
  /** 缺槽精灵名（无 game_base_conf_id 而未编码的槽位；UI 缺槽明示用，2026-09-24） */
  missingNames: string[];
}

/**
 * 解析结果 → 6 槽（落槽唯一实现，2026-10-27）。
 *
 * 按 `slotViews`（解码顺序）落槽（2026-09-28 口径）：缺失精灵**占空普通槽**、随机槽落回
 * 解码位——`team.slots` 位次与码内顺序一一对齐，导入警告弹窗才能按「第 N 位」定位问号与
 * 修正落槽（`missingPets/missingSkills.petIndex` 就是解码槽位号）。
 *
 * 此前粘贴导入（`TeamEditView.applyImportPreview`）与扫码交接（`LineupScanPage.confirmImport`）
 * 各抄了一份同构实现，任一侧改口径都会让两条导入链的落槽错位；统一收在此处（L1-016）。
 */
export function buildSlotsFromImportResult(
  res: LineupImportResult,
  stamp: number = Date.now(),
): TeamSlot[] {
  let petCursor = 0;
  let randomCursor = 0;
  return Array.from({ length: 6 }, (_, i) => {
    const slotId = `slot_${stamp}_${i}`;
    const view = res.slotViews[i];
    if (view?.kind === 'pet') {
      const pet = res.pets[petCursor++];
      return {
        slotId,
        pet: { ...pet, skills: pet.skills.slice(0, 4) },
        slotType: 'normal' as const,
        randomType: null,
      };
    }
    if (view?.kind === 'random') {
      const r = res.randomSlots[randomCursor++];
      if (r) return { slotId, pet: null, slotType: 'random' as const, randomType: r.randomType };
    }
    // missing_pet（缺失精灵占位）或解码不足 6 槽 → 空普通槽
    return { slotId, pet: null, slotType: 'normal' as const, randomType: null };
  });
}

/** 性格完整名（如"胆小 速度+ 物攻-"）→ 性格前缀（如"胆小"） */
function naturePrefix(nature: string | null | undefined): string {
  if (!nature) return '';
  return nature.trim().split(' ')[0];
}

/**
 * 形态级自愈（2026-10-14）：按解码技能面在**同名候选形态**中择优纠偏。
 *
 * 背景：名字（含阵容码备注行）只到**物种**粒度——同名多形态（乌拉塔「极昼的样子」/
 * 「极夜的样子」的 `petName` 都是「乌拉塔」）无法靠名字区分；而技能池是**形态级**硬证据
 * （如滚雪球 7090270 仅极夜可学）。映射表被污染 / 按名兜底取到任意形态时，用解码技能
 * 做二次裁决（用户报告 2026-10-14：导入显示成极昼，码内实为极夜 3541）。
 *
 * 保守裁决规则（防来回摆动、防数据缺漏时乱切，L1-019）：
 * 1. 候选 = 同家族同 `petName` 的非首领形态；≤1 个候选 → 不动；
 * 2. 只统计「至少一个候选技能池里出现过」的解码技能（本地池缺漏的技能不参与打分）；
 * 3. 仅当存在**唯一最优**且**严格**优于当前形态时才切换；平局 / 无证据 / 当前已最优 → 维持。
 */
export function refineFormBySkillCoverage(
  family: PetFamily | undefined,
  form: PetFormEntry,
  decodedSkillGids: Array<number | null | undefined>,
): PetFormEntry {
  if (!family) return form;
  const candidates = family.forms.filter((f) => f.petName === form.petName && f.formType !== 'leader');
  if (candidates.length <= 1) return form;
  const gids = decodedSkillGids.filter((g): g is number => g != null && g !== 0 && g !== RANDOM_SKILL_GAME_ID);
  if (gids.length === 0) return form;
  const pools = candidates.map((f) => new Set(f.skills.map((s) => s.skillId)));
  const relevant = gids.filter((g) => pools.some((p) => p.has(g)));
  if (relevant.length === 0) return form;
  const scores = pools.map((p) => relevant.reduce((n, g) => n + (p.has(g) ? 1 : 0), 0));
  const currentIdx = candidates.findIndex((f) => f.formId === form.formId);
  const currentScore = currentIdx >= 0 ? scores[currentIdx]! : -1;
  let best = -1;
  let bestIdx = -1;
  let bestCount = 0;
  scores.forEach((s, i) => {
    if (s > best) {
      best = s;
      bestIdx = i;
      bestCount = 1;
    } else if (s === best) {
      bestCount += 1;
    }
  });
  if (best <= currentScore || bestCount !== 1) return form;
  return candidates[bestIdx]!;
}

/**
 * 编解码器（WASM）不可用 → 显式用户可见错误（ADR-064 §四：异步边界失败禁止静默吞掉）。
 *
 * 仅把「能力不可用」这一类翻成双语文案（`lineup_code_codec_unavailable`）；其余错误原样上抛，
 * 避免把业务错误（如「阵容码格式无效」）误标成功能不可用。
 *
 * ADR-322（2026-11-09）：翻译后的错误**保留 `messageKey`** —— 此前换成普通 `Error` 后，
 * 调用方的 `err instanceof LineupCodecUnavailableError` 恒为 false（死分支），
 * 扫码页因此永远显示「解码失败」而不是「编解码器不可用」。判据统一走 `messageKey`。
 */
export interface LineupUserFacingError extends Error {
  /** 非空 = 该错误有专属 i18n 文案（`Error.message` 已是当前语言版本）。 */
  messageKey?: string;
}

export function toUserFacingLineupError(err: unknown): LineupUserFacingError {
  if (err instanceof LineupCodecUnavailableError) {
    const wrapped = new Error(i18n.t(err.messageKey)) as LineupUserFacingError;
    wrapped.messageKey = err.messageKey;
    return wrapped;
  }
  return err instanceof Error ? err : new Error(String(err));
}

/** 导入阵容码 → Web 队伍槽位列表 */
export async function importLineupCode(code: string): Promise<LineupImportResult> {
  try {
    return await importLineupCodeImpl(code);
  } catch (err) {
    throw toUserFacingLineupError(err);
  }
}

/** [`importLineupCode`] 实现体（编解码器不可用时抛 `LineupCodecUnavailableError`，由外层翻译）。 */
async function importLineupCodeImpl(code: string): Promise<LineupImportResult> {
  const decoded = await decodeLineupCode(code);
  if (!decoded) throw new Error(i18n.t('lineup_code_invalid_format'));

  const catalog = await loadPetCatalog();
  const skills = await loadSkillCatalog();
  const skillByGameId = new Map(skills.map((s) => [s.gameSkillId, s]));
  // 应对技能视图（battlePatch 合并层：权威清单 − 中和 + 内存新增）：
  // 阵容码导入遇应对技能 ID 给友好警告而非「未找到」误报（对齐 lineup_code_provider.dart:972）
  const counterById = new Map<number, { id: number; name: string; description: string }>(
    getCounterSkillView().map((c) => [c.id, c] as const),
  );

  // 建 gameBaseConfId → (家族 id, form) 反查表（一个 baseConfId 可能对应多个形态，取 default 优先）
  // familyId 必须存家族 id（PetFamily.id），与队伍库槽位语义一致——战斗端 teamToWasmPets
  // 按 family.id 查主形态。存 formId 会导致导入的精灵无法上战场（2026-08-23 修复）。
  const formByBaseConfId = new Map<number, { familyId: number; form: PetFormEntry }>();
  for (const family of catalog) {
    for (const form of family.forms) {
      const id = form.gameBaseConfId;
      if (id == null) continue;
      const existing = formByBaseConfId.get(id);
      if (!existing || (form.formType === 'default' && existing.form.formType !== 'default')) {
        formByBaseConfId.set(id, { familyId: family.id, form });
      }
    }
  }

  // 备注解析（静默修复 + 上报的期望名真源，对齐 Flutter parseSkillNamesFromComment 链路）
  const lineupHash = await hashLineupCode(code);
  const commentEntries = await parsePetCommentEntries(code);
  const skillNamesByPet = await parseSkillNamesFromComment(code);
  // 按名兜底反查表（精灵取 default 形态优先，与 formByBaseConfId 同偏好；技能按名首个命中）
  const formByPetName = new Map<string, { familyId: number; form: PetFormEntry }>();
  for (const family of catalog) {
    for (const form of family.forms) {
      const existing = formByPetName.get(form.petName);
      if (!existing || (form.formType === 'default' && existing.form.formType !== 'default')) {
        formByPetName.set(form.petName, { familyId: family.id, form });
      }
    }
  }
  const skillByName = new Map<string, SkillEntry>();
  for (const s of skills) {
    if (!skillByName.has(s.name)) skillByName.set(s.name, s);
  }

  const warnings: string[] = [];
  const pets: TeamSlotPet[] = [];
  // ADR-057：结构化缺失（导入警告 Modal 的手动补选入口数据源）
  const missingPets: Array<{ petIndex: number; gameId: number }> = [];
  const missingSkills: Array<{ petIndex: number; slotIndex: number; gameId: number; petName?: string }> = [];
  // 解码槽位视图（按解码顺序逐槽一项，与落槽 team.slots 位次对齐；弹窗上下文展示真相源）
  const slotViews: LineupImportSlotView[] = [];
  // 随机精灵位（baseConfId ∈ 哨兵区）：单独收集，不参与普通精灵解析
  // （修复 2026-08-25 既有缺陷：randomSlots 此前未填充导致 TS18004）
  const randomSlots: Array<{ randomType: string | null }> = [];
  // 备注行只对真实精灵书写（随机位注释行无 {} 不入 commentEntries），
  // 故备注下标只对非随机精灵递增，防随机位之后的精灵备注整体错位
  let realPetIndex = -1;
  // formUid / skillUid 反查表（ADR-057 映射手动更正消费：更正锚权威库业务键）
  const formByUid = new Map<string, { familyId: number; form: PetFormEntry }>();
  for (const family of catalog) {
    for (const form of family.forms) {
      if (form.formUid) formByUid.set(form.formUid, { familyId: family.id, form });
    }
  }
  // 家族反查表（形态级自愈 refineFormBySkillCoverage 的候选形态来源）
  const familyById = new Map<number, PetFamily>(catalog.map((f) => [f.id, f]));
  const skillByUid = new Map<string, SkillEntry>();
  for (const s of skills) {
    if (s.skillUid && !skillByUid.has(s.skillUid)) skillByUid.set(s.skillUid, s);
  }

  // ── ADR-066：询问项 / 解析来源 / 验证信号 / 自动落票 ──
  const asks: LineupImportAsk[] = [];
  const resolutions: LineupResolution[] = [];
  const verifyItems: MappingVerifyItem[] = [];
  const autoVoteKeys: Array<{ correction_type: 'pet' | 'skill'; game_id: number }> = [];
  /**
   * 自动落票（ADR-066 D2 `remark_exact`）：**仅**在「id 未命中 + 备注名精确命中本地库」时调用
   * ——此时备注名提供了真值来源；无备注或名未命中的场景一律不落票（防伪 ID/占位值被固化为权威映射）。
   */
  const fileAutoVote = (c: MappingCorrection): void => {
    autoVoteKeys.push({ correction_type: c.type, game_id: c.gameId });
    void submitMappingCorrectionWithId(c);
  };

  for (let petIndex = 0; petIndex < decoded.pets.length; petIndex++) {
    const pet = decoded.pets[petIndex];
    // 随机精灵位：baseConfId-10000 反查指定属性（占位 unit_type 兜底 null）；
    // 哨兵 ID 不参与未知映射检测（协议占位符，非可修复映射）
    if (await isRandomPet(pet.baseConfId)) {
      randomSlots.push({ randomType: await randomPetRandomType(pet.baseConfId) });
      slotViews.push({ kind: 'random', name: null, iconUrl: null, skills: [] });
      resolutions.push({ petIndex: -1, slotIndex: null, source: 'random' });
      continue;
    }
    realPetIndex += 1;
    // 备注期望名（按位对齐；同名多形态不去重，见 parsePetCommentEntries）
    const commentPetName = commentEntries[realPetIndex]?.petName ?? null;
    // 精灵映射补丁先行（old→new 反查，未命中原样返回）；警告仍报原 ID 便于诊断
    let entry = formByBaseConfId.get(resolveMappedGamePetId(pet.baseConfId));
    let petResolution: LineupResolutionSource = entry ? 'id_exact' : 'missing';
    let petTargetUid: string | null = entry ? (entry.form.formUid ?? null) : null;
    let petEffectiveName: string | null = entry ? entry.form.petName : null;
    // 备注兜底自动落票**延后**到形态精修之后（票面目标必须是最终采用的形态）
    let pendingRemarkVote: { targetFormUid: string; targetName: string } | null = null;
    if (!entry) {
      // ADR-057：映射手动更正（多方验证晋升的 global 清单）优先于按名兜底
      const corrected = resolveCorrectedPet(pet.baseConfId);
      const byCorrection = corrected ? formByUid.get(corrected.formUid) : undefined;
      if (byCorrection) {
        entry = byCorrection;
        petResolution = 'corrected';
        petTargetUid = corrected?.formUid ?? null;
        petEffectiveName = byCorrection.form.petName;
      } else {
        // 按备注名兜底静默修复（对齐 Flutter defaultFormByName / Android findFormByName）
        const fallback = commentPetName ? formByPetName.get(commentPetName) : undefined;
        if (fallback) {
          entry = fallback;
          petResolution = 'remark_fallback';
          petTargetUid = fallback.form.formUid ?? null;
          petEffectiveName = fallback.form.petName;
          // ADR-066 D2：备注名精确命中 = 真值来源 ⇒ 自动落一张 personal 票（首票对本人生效，D1）。
          // 同名多形态时 formByPetName 取到的形态未必是技能面指向的形态，故落票延后到
          // refineFormBySkillCoverage 之后；若精修改判则**不落票**（remark_exact 证据只担保
          // 物种名，形态级目标是技能面推断，不得混入权威映射表，L1-019）。
          if (fallback.form.formUid) {
            pendingRemarkVote = { targetFormUid: fallback.form.formUid, targetName: fallback.form.petName };
          }
        }
        reportMapping({
          type: 'pet',
          gameId: pet.baseConfId,
          petName: commentPetName,
          pokedexNo: fallback ? fallback.form.pokedexNo : null,
          lineupHash,
          reportKind: 'unknown',
          mappedUid: null,
        });
      }
    }
    if (!entry) {
      warnings.push(i18n.t('lineup_code_pet_not_found', { id: pet.baseConfId }));
      missingPets.push({ petIndex, gameId: pet.baseConfId });
      resolutions.push({ petIndex, slotIndex: null, source: 'missing' });
      // 缺失精灵占槽保持解码顺序（弹窗头像队列「?」占位；修正落槽按位对齐）
      slotViews.push({
        kind: 'missing_pet',
        name: null,
        iconUrl: null,
        skills: [],
        missingIdx: missingPets.length - 1,
      });
      continue;
    }
    // ── 形态级自愈（2026-10-14）：解码技能面裁决同名多形态 ──
    // 名字只到物种粒度（备注行「乌拉塔」不带形态后缀），同名形态（极昼/极夜）只能靠
    // 技能池区分（滚雪球仅极夜可学）；映射污染 / 按名兜底取错形态时在此纠偏。
    const refinedForm = refineFormBySkillCoverage(familyById.get(entry.familyId), entry.form, pet.skillIds);
    const formRefined = refinedForm !== entry.form;
    const form = refinedForm;
    resolutions.push({ petIndex, slotIndex: null, source: petResolution, formRematched: formRefined || undefined });
    if (pendingRemarkVote && !formRefined) {
      fileAutoVote({
        type: 'pet',
        gameId: pet.baseConfId,
        targetFormUid: pendingRemarkVote.targetFormUid,
        targetName: pendingRemarkVote.targetName,
        lineupHash,
        evidenceKind: 'remark_exact',
      });
    }
    // ADR-066 D1/D4：我的票与现行全局映射分歧 → 生成询问行（不静默取一方、不阻断导入）
    const petConflict = correctionConflictOf('pet', pet.baseConfId);
    if (petConflict) {
      asks.push({
        kind: 'conflict',
        correctionType: 'pet',
        gameId: pet.baseConfId,
        petIndex,
        slotIndex: null,
        remarkName: commentPetName,
        effectiveName: petEffectiveName,
        effectiveUid: petTargetUid,
        mineName: petConflict.mineName,
        mineUid: petConflict.mineUid,
        petName: form.petName,
      });
    } else if (
      petResolution !== 'remark_fallback' &&
      commentPetName &&
      petEffectiveName &&
      commentPetName !== petEffectiveName &&
      formByPetName.get(commentPetName) != null
    ) {
      // ADR-066 D5：备注名在本地库存在另一个目标 ⇒ 错配候选（询问行）
      asks.push({
        kind: 'mismatch',
        correctionType: 'pet',
        gameId: pet.baseConfId,
        petIndex,
        slotIndex: null,
        remarkName: commentPetName,
        effectiveName: petEffectiveName,
        effectiveUid: petTargetUid,
        remarkUid: formByPetName.get(commentPetName)?.form.formUid ?? null,
        petName: form.petName,
      });
    } else if ((petResolution === 'id_exact' || petResolution === 'corrected') && !formRefined) {
      // ADR-066 D6：映射命中且备注名一致（或无备注基准）→ 记一次验证信号。
      // 形态精修改判（技能面与映射目标不一致）时**不记**：验证会把存疑映射推进晋升链，
      // 而改判形态只是本地推断、也不得伪装成验证信号（L1-019）。
      if (petTargetUid && (!commentPetName || commentPetName === petEffectiveName)) {
        verifyItems.push({
          correction_type: 'pet',
          game_id: pet.baseConfId,
          target_form_uid: petTargetUid,
        });
      }
    }

    // 性格：natureId 原始 ±属性 + posAttr/negAttr 道具修正分别覆盖 → 实际性格
    // （core 纯函数 resolveEffectiveNatureId；此前只读 natureId 原始性格，道具修正丢失）
    const effectiveNatureId = await resolveEffectiveNatureId(pet.natureId, pet.posAttrType, pet.negAttrType);
    let nature: string | null = null;
    if (effectiveNatureId != null) {
      const prefix = NATURE_ID_TO_NAME[effectiveNatureId];
      const mod = NATURE_ID_TO_MODIFIER[effectiveNatureId];
      if (prefix && mod) nature = `${prefix} ${statLabel(mod[0])}+ ${statLabel(mod[1])}-`;
    }

    // 技能：game_skill_id → 本地技能 id（技能映射补丁先行；导出侧由本地 id 反推，保真不受影响）
    const skillIds: number[] = [];
    // ADR-065 D6 导出保真：与 skillIds 同序的**原游戏技能 ID**（本地映射缺失/按名兜底
    // 修复时仍保留原 ID，导出优先复用它，避免「导入什么、导出什么」断裂）。
    const gameSkillIds: Array<number | null> = [];
    const expectedSkillNames = commentPetName ? skillNamesByPet.get(commentPetName) : undefined;
    let skillSlot = -1;
    // 技能槽名视图（按码内槽位对齐；命中→技能名，码内空槽→''，未识别→null）
    const slotSkillNames: Array<string | null> = pet.skillIds.map(() => null);
    for (const rawGid of pet.skillIds) {
      skillSlot += 1;
      if (rawGid === 0) continue;
      // 随机技能哨兵不参与未知映射检测（协议占位符，非可修复映射）
      if (rawGid === RANDOM_SKILL_GAME_ID) continue;
      // 2026-12-03（DBT-DATA-086）：旧 7999xxx 本地 id 单向收敛到协议 id。
      // 后续查表/落槽/导出统一用规范 id ⇒ 导出的阵容码不再携带游戏不识别的旧 id。
      const gid = canonicalSkillGameId(rawGid);
      const expectedName = expectedSkillNames?.[skillSlot] ?? null;
      let skill = skillByGameId.get(resolveMappedGameSkillId(gid));
      let skillTargetUid: string | null = skill?.skillUid ?? null;
      let skillEffectiveName: string | null = skill?.name ?? null;
      if (!skill) {
        // ADR-057：映射手动更正优先于按名兜底（多方验证晋升的 global 清单）
        const corrected = resolveCorrectedSkill(gid);
        const byCorrection = corrected ? skillByUid.get(corrected.skillUid) : undefined;
        if (byCorrection) {
          skill = byCorrection;
          skillTargetUid = corrected?.skillUid ?? null;
          skillEffectiveName = byCorrection.name;
        }
      }
      if (skill && expectedName && !fuzzyMatchSkillName(skill.name, expectedName)) {
        // 名字不符：先按「备注名在本地库是否存在」分流（ADR-066 D5）
        // - 存在另一个目标 ⇒ 错配候选：按期望名兜底替换 + 上报（既有行为）+ 询问行（本批新增）
        // - 本地库无此名 ⇒ 判「本地名过时 / 游戏改名」：**保持映射结果**，只留 name_stale 线索，
        //   消灭改名场景下每次导入都产出假「错误映射」的噪音。
        const byName = skillByName.get(expectedName);
        reportMapping({
          type: 'skill',
          gameId: gid,
          skillName: expectedName,
          mappedSkillName: skill.name,
          petName: commentPetName ?? form.petName,
          lineupHash,
          reportKind: byName ? 'wrong_target' : 'name_stale',
          mappedUid: skillTargetUid,
        });
        if (byName) {
          asks.push({
            kind: 'mismatch',
            correctionType: 'skill',
            gameId: gid,
            petIndex,
            slotIndex: skillSlot,
            remarkName: expectedName,
            effectiveName: skill.name,
            effectiveUid: skillTargetUid,
            remarkUid: byName.skillUid ?? null,
            petName: commentPetName ?? form.petName,
          });
          skill = byName;
          skillTargetUid = byName.skillUid ?? null;
          skillEffectiveName = byName.name;
        }
      }
      if (skill) {
        skillIds.push(skill.id);
        gameSkillIds.push(gid);
        slotSkillNames[skillSlot] = skill.name;
        resolutions.push({ petIndex, slotIndex: skillSlot, source: 'id_exact' });
        // ADR-066 D6：映射命中且备注名一致（或备注名缺失无法核对）→ 记验证信号
        if (skillTargetUid && (!expectedName || fuzzyMatchSkillName(skillEffectiveName ?? skill.name, expectedName))) {
          verifyItems.push({
            correction_type: 'skill',
            game_id: gid,
            target_skill_uid: skillTargetUid,
          });
        }
        // ADR-066 D1/D4：我的票与现行映射分歧 → 询问行（不静默取一方）
        const skillConflict = correctionConflictOf('skill', gid);
        if (skillConflict) {
          asks.push({
            kind: 'conflict',
            correctionType: 'skill',
            gameId: gid,
            petIndex,
            slotIndex: skillSlot,
            remarkName: expectedName,
            effectiveName: skillEffectiveName ?? skill.name,
            effectiveUid: skillTargetUid,
            mineName: skillConflict.mineName,
            mineUid: skillConflict.mineUid,
            petName: commentPetName ?? form.petName,
          });
        }
        continue;
      }
      // 未知映射：期望名按名兜底（命中=静默修复，对齐 Flutter :1013）；否则应对技能 / 未找到警告
      const byName = expectedName ? skillByName.get(expectedName) : undefined;
      if (byName) {
        skillIds.push(byName.id);
        gameSkillIds.push(gid);
        slotSkillNames[skillSlot] = byName.name;
        resolutions.push({ petIndex, slotIndex: skillSlot, source: 'remark_fallback' });
        // ADR-066 D2：id 未命中 + 备注名精确命中 ⇒ 真值来源，自动落一张 personal 票
        if (byName.skillUid) {
          fileAutoVote({
            type: 'skill',
            gameId: gid,
            targetSkillUid: byName.skillUid,
            targetName: byName.name,
            lineupHash,
            evidenceKind: 'remark_exact',
          });
        }
      } else if (counterById.has(gid)) {
        warnings.push(i18n.t('lineup_code_skill_counter', { name: form.petName, id: gid, counter: counterById.get(gid)!.name }));
        slotSkillNames[skillSlot] = counterById.get(gid)!.name;
        resolutions.push({ petIndex, slotIndex: skillSlot, source: 'missing' });
      } else {
        warnings.push(i18n.t('lineup_code_skill_not_found', { id: gid }));
        missingSkills.push({ petIndex, slotIndex: skillSlot, gameId: gid, petName: form.petName });
        resolutions.push({ petIndex, slotIndex: skillSlot, source: 'missing' });
      }
      reportMapping({
        type: 'skill',
        gameId: gid,
        skillName: expectedName,
        mappedSkillName: null,
        petName: commentPetName ?? form.petName,
        lineupHash,
        reportKind: 'unknown',
        mappedUid: null,
      });
    }

    // 个体值：natureData 加点属性类型（**PERCENT 枚举 79-84**，与 pos/neg 段的
    // 非 PERCENT 1-6 是两个编码空间；对齐 Flutter attributeTypeToStatName）
    // → 对应项 ×6 满值（分享语义：加点自动加满）
    const ivs: SlotIvs = {};
    for (const attrType of pet.ivAttributes) {
      const stat = PERCENT_ATTR_TO_STAT[attrType] as IvStat | undefined;
      if (stat) ivs[stat] = 60;
    }

    pets.push({
      familyId: entry.familyId,
      name: form.petName,
      iconUrl: petAvatarUrl(form.petName, form),
      // 形态级落槽（2026-10-14 修复：此前漏落 formId，下游 `pet.formId ?? family.mainForm`
      // 一律回退主形态——同名多形态如乌拉塔 极夜被显示/上场成极昼）。familyId 存家族 id
      // 的语义不变（2026-08-23 修复的是「把 formId 塞进 familyId 字段」，两者是独立字段）。
      formId: form.formId,
      nature,
      ivs: Object.keys(ivs).length > 0 ? ivs : undefined,
      // 血脉：bloodId → 'leader' / 'type:xxx'；0 = 未设置（游戏不存在无血脉），
      // 按形态首个系别兜底（2026-11-20 用户口径；与导出同口径）
      bloodline: (await bloodIdToBloodline(pet.bloodId)) ?? (form.primaryType ? `type:${form.primaryType}` : null),
      skills: skillIds,
      // ADR-065 D6 导出保真：保留码内原游戏 ID（精灵 + 技能），导出优先复用
      gameBaseConfId: pet.baseConfId,
      gameSkillIds: gameSkillIds.length > 0 ? gameSkillIds : null,
    });
    slotViews.push({
      kind: 'pet',
      name: form.petName,
      iconUrl: petAvatarUrl(form.petName, form),
      skills: slotSkillNames,
    });
  }

  // ADR-066 D6：验证信号批量上报（命中且备注名一致；fire-and-forget，不阻断导入）。
  submitMappingVerifies(verifyItems);


  return {
    pets,
    randomSlots,
    resonanceMagic: decoded.magicId != null ? (MAGIC_ID_TO_NAME[decoded.magicId] ?? null) : null,
    warnings,
    missingPets,
    missingSkills,
    lineupHash,
    asks,
    resolutions,
    autoVoteKeys,
    slotViews,
  };
}

/** 本地属性名 → 中文标签（对齐 Web teamStore NATURES 文案） */
function statLabel(stat: string): string {
  switch (stat) {
    case 'attack': return '物攻';
    case 'magicAttack': return '魔攻';
    case 'defense': return '物防';
    case 'magicDefense': return '魔防';
    case 'speed': return '速度';
    case 'hp': return '生命';
    default: return stat;
  }
}

/** 模糊匹配技能名（去空格/标点 + 小写后比较；对齐 Android fuzzyMatchSkillName，吸收游戏名与本地名的标点差异） */
function fuzzyMatchSkillName(localName: string, expectedName: string): boolean {
  const normalize = (s: string) => s.replace(/[\s,、，。；;：:！!？?（）()【】\[\]「」]/g, '').toLowerCase();
  return normalize(localName) === normalize(expectedName);
}

/**
 * 导出 Web 队伍 → 阵容码（含格式化备注文本）。
 *
 * 文本模板**对齐游戏原生导出**（ADR-065 D1，Web/Android 逐字符同模板）：
 *
 * ```text
 * ### <队名>
 * # 魔法：<共鸣魔法名>          ← 无魔法时省略该行
 * #
 * # <精灵名>：<血脉名>、{技1、技2、技3、技4}   ← 仅「真正编码进码」的槽位，与码一一对应
 * # …
 * #
 * <纯码>
 * #
 * #<使用说明>
 * ```
 *
 * 两条硬约束（ADR-065 §1.2 / §1.3）：
 * 1. **除码行外每一行都必须以 `#` 开头**——三端解码头按「丢弃空行与 `#` 行、其余拼接为码」
 *    解析，未注释的说明行会被拼进码体导致整码不可导入（本批修的 P0）；
 * 2. 备注行**只对编码成功的槽位产出且顺序一致**——备注是导入侧按名兜底（自愈）的唯一
 *    期望名来源，多写/少写一行都会让后续精灵按名兜底整体错位。
 */
export async function exportLineupCode(team: Team, catalog?: PetFamily[], skills?: SkillEntry[]): Promise<LineupExportResult> {
  try {
    return await exportLineupCodeImpl(team, catalog, skills);
  } catch (err) {
    throw toUserFacingLineupError(err);
  }
}

/** [`exportLineupCode`] 实现体（编解码器不可用时抛 `LineupCodecUnavailableError`，由外层翻译）。 */
async function exportLineupCodeImpl(team: Team, catalog?: PetFamily[], skills?: SkillEntry[]): Promise<LineupExportResult> {
  const cat = catalog ?? (await loadPetCatalog());
  const skillList = skills ?? (await loadSkillCatalog());
  const skillByLocalId = new Map(skillList.map((s) => [s.id, s]));
  const formByLocalId = new Map<number, PetFormEntry>();
  const familyById = new Map(cat.map((f) => [f.id, f]));
  for (const family of cat) {
    for (const form of family.forms) {
      formByLocalId.set(form.formId, form);
    }
  }

  const warnings: string[] = [];
  const missingNames: string[] = [];
  // 有效槽位 = 普通精灵位 + 随机精灵位（随机位不绑定精灵但可编码回游戏阵容码）
  const filled = team.slots.filter((s) => s.pet || s.slotType === 'random');

  // ADR-065 D5：petNum = 实际编码精灵数（去掉「至少 3」下限，**永不产出空精灵段**——
  // 实测真实游戏码「声明数 = 实填数」且无空段；编码失败的槽位不占位（压缩后仍与备注一一对应））
  const encoded: Array<{ pet: DecodedPetInfo; remark: string }> = [];
  for (const slot of filled) {
    // 随机槽位编码回游戏阵容码：baseConfId=10000+unit_type + 个体/技能哨兵
    // （与 decode 侧 isRandom 判定互为逆操作，round-trip 稳定，对齐 Android buildExportLineupCode）。
    if (slot.slotType === 'random') {
      const unitType = slot.randomType ? ELEMENT_TO_GAME_UNIT_TYPE[slot.randomType] : undefined;
      // 随机位备注无 `{}` ⇒ 我方解析器不产出条目、不参与备注索引（不会让后续精灵错位）
      const typeLabel = slot.randomType
        ? `（${getTypeName(tr, slot.randomType)}系）`
        : '';
      encoded.push({
        pet: {
          baseConfId: RANDOM_PET_BASE + (unitType ?? 0),
          bloodId: 0,
          natureId: 0,
          // 实测游戏导出（2026-10-27 用户四组码）：随机位加点段为空、技能段全 0。
          ivAttributes: [],
          skillIds: [0, 0, 0, 0],
          posAttrType: 0,
          negAttrType: 0,
        },
        remark: `# ${i18n.t('lineup_code_comment_random')}${typeLabel}`,
      });
      continue;
    }
    const pet = slot.pet!;
    // 优先按槽位 formId 反查精确形态；缺省回退家族主形态（对齐 Flutter 阵容码精确还原）
    const family = familyById.get(pet.familyId);
    const form = pet.formId != null ? formByLocalId.get(pet.formId) : undefined;
    const resolvedForm = form ?? family?.mainForm;
    // ADR-065 D6 导出保真：优先复用导入时保留的原游戏 ID（映射缺失/按名兜底修复的槽位
    // 否则导出即失真）；缺省回退图鉴反查（既有行为）
    const baseConfId = pet.gameBaseConfId ?? resolvedForm?.gameBaseConfId;
    if (baseConfId == null) {
      warnings.push(i18n.t('lineup_code_pet_no_base_conf_id', { name: pet.name }));
      missingNames.push(pet.name);
      continue;
    }

    // 性格 → natureId（按前缀匹配）
    const prefix = naturePrefix(pet.nature);
    const natureId = Object.entries(NATURE_ID_TO_NAME).find(([, n]) => n === prefix)?.[0];
    const natureMod = natureId != null ? NATURE_ID_TO_MODIFIER[Number(natureId)] : undefined;
    const posAttrType = natureMod ? (STAT_TO_NON_PERCENT_ATTR[natureMod[0]] ?? 0) : 0;
    const negAttrType = natureMod ? (STAT_TO_NON_PERCENT_ATTR[natureMod[1]] ?? 0) : 0;

    // 技能 → game_skill_id（保真优先：原码内 ID 与本地技能同序保留；缺省回退本地技能的游戏 ID）
    const skillIds: number[] = [];
    const skillNames: string[] = [];
    const preservedGameSkillIds = pet.gameSkillIds ?? null;
    for (let i = 0; i < 4; i++) {
      // 2026-12-03（DBT-DATA-086）：旧 7999xxx → 协议 id 归一（导出禁写旧 id）。
      // 保留位（ADR-065 D6）也统一过归一，历史队伍导出即自动收敛。
      const localId = canonicalSkillGameId(pet.skills[i]);
      const skill = localId > 0 ? skillByLocalId.get(localId) : undefined;
      const gid = canonicalSkillGameId(preservedGameSkillIds?.[i] ?? (skill ? skill.gameSkillId : 0));
      skillIds.push(gid);
      if (gid && skill?.name) skillNames.push(skill.name);
    }

    // 个体值 → 加点属性类型（最多 3 项；**PERCENT 枚举 79-84**，对齐游戏
    // NatureDataList 编码空间；此前误用非 PERCENT 1-6 导致游戏端解析错位）
    const ivAttributes: number[] = [];
    for (const [stat, v] of Object.entries(pet.ivs ?? {})) {
      if (v && v > 0) {
        const attr = STAT_TO_PERCENT_ATTR[stat];
        if (attr) ivAttributes.push(attr);
      }
    }

    // 游戏不存在「无血脉」：槽位未设置血脉时按形态首个系别兜底（2026-11-20 用户口径）。
    // 只有形态也无法解析（映射缺失）时才退回 None → 1（普通系血脉）的结构性兜底。
    const effectiveBloodline = pet.bloodline || (resolvedForm?.primaryType ? `type:${resolvedForm.primaryType}` : null);
    const bloodId = await bloodlineToBloodId(effectiveBloodline);
    const bloodlineLabel = await bloodlineNameOf(bloodId);
    encoded.push({
      pet: {
        baseConfId,
        bloodId,
        natureId: natureId != null ? Number(natureId) : 0,
        ivAttributes: ivAttributes.slice(0, 3),
        skillIds,
        posAttrType,
        negAttrType,
      },
      // 备注：血脉名由码内 bloodId 反推（同源，结构上不可能与码不一致；CORR-LINEUP-001
      // 口径 = 属性中文名 + 「系血脉」）；技能括号恒在 —— 无技能写 `{}`，避免该行不产出
      // 条目导致后续精灵按名兜底整体错位（ADR-065 D3）
      remark: `# ${resolvedForm?.petName ?? pet.name}：${bloodlineLabel}、{${skillNames.join('、')}}`,
    });
  }

  if (encoded.length === 0) {
    return { code: '', formattedCode: '', warnings, missingNames };
  }

  // 共鸣魔法：Team.magicId 即道具 item_id（104001 等，与 MAGIC_NAME_TO_ID 同空间）。
  // ADR-064 分歧 #1（本批采用 Rust 口径）：`encodeLineupCode` **原样编码**任何 magicId，
  // **不再静默丢弃表外值**（丢弃会让 decode → encode 丢字段 = 静默数据丢失）；
  // 修复 W-P1-14 的「此前恒传 null，导入即丢共鸣魔法」语义保持不变。UI 只提供已上线魔法
  // （来源 = MAGIC_NAME_TO_ID），如需硬过滤请在展示层用 `isKnownMagicId` 判定。
  const code = await encodeLineupCode({
    version: 1,
    petNum: encoded.length,
    pets: encoded.map((e) => e.pet),
    magicId: team.magicId,
    // ADR-065 D4：teamType 写 5 —— 实测不变量（两份独立真实游戏码均 5；本仓测试码生成器
    // 亦按「5 = 6v6 排位」约定）。语义未解，按实测常量写并留痕，不反向推断。
    teamType: 5,
  });

  // 格式化文本（对齐游戏内复制格式；`#` 行分隔 + 说明行注释化，见函数头两条硬约束）
  const magicName = team.magicId != null ? await magicDisplayName(team.magicId) : null;
  const lines: string[] = [`### ${team.name}`];
  if (magicName) lines.push(`# ${i18n.t('lineup_code_comment_magic', { name: magicName })}`);
  lines.push('#');
  for (const e of encoded) lines.push(e.remark);
  lines.push('#', code, '#', `#${i18n.t('lineup_code_usage_hint')}`);

  return { code, formattedCode: lines.join('\n'), warnings, missingNames };
}

/** i18n 字符串取值（`getTypeName` 形参类型为 `(key: string) => string`） */
function tr(key: string): string {
  return i18n.t(key);
}

/**
 * 技能列表变更后重建「原游戏技能 ID」配对（ADR-065 D6）。
 *
 * 配对语义 = 与 `skills` **同序同位**（导入时按码内槽位顺序写入）。技能槽被增删改后若不同步
 * 重建，保留的原游戏 ID 会错配到别的技能上 ⇒ 导出**静默错码**（比丢失保真更危险）。
 *
 * 规则（按**技能身份**而非仅位次，容忍中途删除造成的位移）：
 * 1. 同位技能未变 → 沿用原游戏 ID；
 * 2. 位移（中途删除）→ 按技能 id 反查其在原列表中的位置，沿用该位置的原 ID；
 * 3. 新加 / 替换的技能 → 取该技能本地的 `gameSkillId`（查无 → `null`，导出侧再回退本地反查）；
 * 4. `prevIds` 缺省（非码导入槽位）→ 原样返回。
 */
export function realignGameSkillIds(
  prevSkills: number[],
  prevIds: Array<number | null> | null | undefined,
  nextSkills: number[],
  skillById: Map<number, SkillEntry>,
): Array<number | null> | null {
  if (!prevIds || prevIds.length === 0) return prevIds ?? null;
  return nextSkills.map((sid, i) => {
    if (prevSkills[i] === sid) return prevIds[i] ?? null;
    const prevIdx = prevSkills.lastIndexOf(sid);
    if (prevIdx >= 0 && prevIds[prevIdx] != null) return prevIds[prevIdx] ?? null;
    return skillById.get(sid)?.gameSkillId ?? null;
  });
}

/** 码内血脉 ID → 备注用血脉名（CORR-LINEUP-001：属性中文名 + 「系血脉」；1 = 普通系血脉） */
async function bloodlineNameOf(bloodId: number): Promise<string> {
  const bloodline = await bloodIdToBloodline(bloodId);
  if (bloodline === 'leader') return i18n.t('team_edit_bloodline_leader');
  if (bloodline?.startsWith('type:')) {
    return `${getTypeName(tr, bloodline.slice(5))}${i18n.t('team_edit_bloodline_suffix')}`;
  }
  return i18n.t('team_edit_bloodline_none');
}

/** 共鸣魔法 item_id → 展示名（resonance_magics.json；未命中 → null，此时备注省略魔法行） */
async function magicDisplayName(itemId: number): Promise<string | null> {
  try {
    const res = await seedDataSource.loadResonanceMagics();
    return (res.resonance_magics ?? []).find((m) => m.item_id === itemId)?.name ?? null;
  } catch {
    return null;
  }
}

/** ADR-405 D8：共鸣魔法 item_id → 展示名（供 `teamToServerSpec` 注入；未命中 ⇒ null）。 */
export async function resonanceMagicName(itemId: number): Promise<string | null> {
  return magicDisplayName(itemId);
}

/** Web 队伍槽位 → Team（仅用于前端内部组装，不入库；randomSlots 落随机槽位，与 TeamEditPage 同构） */
export function slotPetsToTeam(
  name: string,
  pets: TeamSlotPet[],
  magicId: number | null,
  randomSlots: Array<{ randomType: string | null }> = [],
): Team {
  return {
    id: `code_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`,
    name,
    slots: Array.from({ length: 6 }, (_, i) => {
      const slotId = `slot_${Date.now()}_${i}`;
      if (i < pets.length) {
        return { slotId, pet: pets[i], slotType: 'normal' as const, randomType: null };
      }
      const r = randomSlots[i - pets.length];
      if (r) return { slotId, pet: null, slotType: 'random' as const, randomType: r.randomType };
      return { slotId, pet: null };
    }),
    magicId,
    tags: [],
    description: '阵容码导入',
    updatedAt: Date.now(),
  };
}
