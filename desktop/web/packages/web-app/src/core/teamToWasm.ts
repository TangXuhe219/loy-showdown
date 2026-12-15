/**
 * 队伍/形态 → WASM 引擎快照精灵转换（共享纯逻辑）
 *
 * 供战斗助手 / 左右互搏 / AI 匹配对战共用：将图鉴形态 + 性格 + 个体值
 * 解析为 battle-core 快照精灵。
 *
 * 个体值语义（对齐 Flutter）：
 * - 槽位未设置 ivs（undefined）→ 按满个体（balancedIvs 全 60）计算（旧数据兜底）
 * - 槽位已设置 ivs → 用实际加点（未选中项 = 0，本地真实加点语义）
 *
 * ✅ 符合 L1-001（纯逻辑层）、L2-011（防复制粘贴）
 */
import { formWeightKg, buildEvolutionForm } from '../data/petCatalog';
import { normalizeBallTypeKey } from '../data/petBuildBalls';
import type { PetFormEntry } from '../data/petCatalog';
import type { SkillEntry } from '../data/skillCatalog';
import type { SlotIvs } from '../data/teamStore';
import { calculatePetStats, parseNatureModifier, balancedIvs, type Stats } from '../wasm/damageCore';

/**
 * 槽位 ivs（Partial）→ 完整六维 Stats（未选中项补 0；缺省整对象 → 满个体）。
 *
 * 脏值防御（2026-09-21）：合法内部值域 0~60（UI 档位 0/42/48/54/60）。修复前
 * teamSync 下载侧曾把 Flutter/Android 上传的内部值误 ×6 写入本地存档（如 360），
 * 已产生的脏档在此归一（>60 → ÷6 还原），保护速度线与 WASM 对战两条消费链。
 */
export function slotIvsToStats(ivs: SlotIvs | undefined): Stats {
  if (!ivs) return balancedIvs();
  const norm = (v: number | undefined): number => {
    if (!v || v <= 0) return 0;
    return v > 60 ? Math.round(v / 6) : v;
  };
  return {
    hp: norm(ivs.hp),
    attack: norm(ivs.attack),
    magicAttack: norm(ivs.magicAttack),
    defense: norm(ivs.defense),
    magicDefense: norm(ivs.magicDefense),
    speed: norm(ivs.speed),
  };
}

/**
 * 槽位血脉 → 引擎快照血脉字段。
 * 格式：'type:fire'（系别血脉）→ { element:'fire', type:'type' }；'leader' → { type:'leader' }；null → 均 None。
 */
export function slotBloodlineToWasm(bloodline: string | null | undefined): { bloodline_element: string | null; bloodline_type: string | null } {
  if (!bloodline) return { bloodline_element: null, bloodline_type: null };
  if (bloodline === 'leader') return { bloodline_element: null, bloodline_type: 'leader' };
  if (bloodline.startsWith('type:')) {
    return { bloodline_element: bloodline.slice(5), bloodline_type: 'type' };
  }
  return { bloodline_element: null, bloodline_type: null };
}

/**
 * 退化链构建（DBT-ENGINE-008 退化链专项）：家族非首领形态按进化阶段升序 → 链阶。
 * 首领形态不在链中（has_leader_form / leader_* 承载）。
 * 返回 null = 家族无可构建链（<2 阶非首领形态）。
 */
/** 退化链一阶（对齐协议 DevolutionStageSpec / 引擎 DevolutionStage） */
export interface DevolutionChainStage {
  name: string | null;
  trait_name: string | null;
  hp: number;
  attack: number;
  magic_attack: number;
  defense: number;
  magic_defense: number;
  speed: number;
  /** 属性（协议 DevolutionStageSpec 必填，无 serde default；缺失 = 服务端拒收整个 TeamSpec） */
  type1: string;
  type2: string | null;
}

export function buildDevolutionChain(
  familyForms: PetFormEntry[],
  currentForm: PetFormEntry,
): { chain: DevolutionChainStage[]; initialIndex: number } | null {
  // 退化链按 evolvesFromId 祖先链追溯（2026-10-19 修复）：
  // 旧实现取「家族全部非首领形态按 stage 排序」，遇到 variant 家族（如化蝶有
  // 奇丽花/幽冥眼/平常/喵喵 四个同阶 variant）会把同阶兄弟塞进链里，萌化一层
  // 退到另一个 variant 而不是真正的上一阶（毛毛→爬爬）。Android 参考实现
  // （BattleTeamSpecBuilder.kt ancestors）用 evolvesFromUid 追溯，Web 对齐。
  const byFormId = new Map(familyForms.map((f) => [f.formId, f]));
  const ancestors: PetFormEntry[] = [];
  let cursor: PetFormEntry | undefined = currentForm;
  let guard = 0;
  while (cursor && guard++ < 8) {
    ancestors.unshift(cursor);
    cursor = cursor.evolvesFromId != null ? byFormId.get(cursor.evolvesFromId) : undefined;
  }
  const lineage = ancestors.filter((f) => !f.formType.includes('leader'));
  const stages = lineage.length >= 2
    ? lineage
    : familyForms
        .filter((f) => !f.formType.includes('leader'))
        .sort((a, b) => (a.evolutionStage ?? 99) - (b.evolutionStage ?? 99));
  // 参考端口径（pet_form_spec_converter.dart / 服务端 pack_expander）：过滤后 <2 阶
  // = 不可退化，不成链（单元素链对引擎 evolve_up / retreat_stage 均无效果）
  if (stages.length < 2) return null;
  const chain = stages.map((f) => ({
    name: f.formName ? `${f.petName}${f.formName}` : f.petName,
    trait_name: f.trait?.name ?? null,
    hp: f.baseStats.hp,
    attack: f.baseStats.attack,
    magic_attack: f.baseStats.magicAttack,
    defense: f.baseStats.defense,
    magic_defense: f.baseStats.magicDefense,
    speed: f.baseStats.speed,
    type1: f.primaryType,
    type2: f.secondaryType ?? null,
  }));
  // 初始索引 = 当前形态在链中的位置；首领形态 → 链末尾（最高非首领阶）
  const pos = stages.findIndex((f) => f.formId === currentForm.formId);
  const initialIndex = pos >= 0 ? pos : chain.length - 1;
  return { chain, initialIndex };
}

/**
 * 技能目录条目 → 引擎技能规格（`SnapSkill` 形状）。**单点**（L1-016）：
 * 带入配置（`toWasmPetForm`）与「若 X 对 Y 使用技能 S」的事后预估
 * （`battlePreviewSkillsAgainst`，ADR-404 G+H）共用——候选技能不在携带面里时，
 * 连击 / 应对 / 蓄力等判定字段也必须按技能真源填全，否则引擎按普通单段技算。
 */
export function skillEntryToSnapSkill(s: SkillEntry) {
  return {
    name: s.name,
    power: s.power ?? 0,
    type: s.type,
    category: s.category,
    priority: s.priority,
    // 能耗真值透传（2026-10-31）：**0 能耗技能必须保留 0**（聚能/魔法增效/取念…）。
    // 旧实现 `Math.max(1, costBase)` 把所有 0 能耗技能抬成 1 ⇒ 引擎侧
    // 「贮藏 = +50% + 每携带 1 个 0 能耗技能 +50%」恒少算（实机：应 +200% 只给 +50%）。
    // 缺省（undefined/null）才回落 1，避免把数据缺口当免费技能（L1-019 不静默）。
    energy_cost: Math.max(0, s.costBase ?? 1),
    max_hits: s.maxHits,
    has_additional_effects: s.hasAdditionalEffects,
    transmission: s.transmission,
    has_burst: s.hasBurst,
    counter_type: s.counterType,
    is_combo: s.isCombo,
    is_interrupt: s.isInterrupt,
    is_charge_skill: s.isChargeSkill,
    is_swift: s.isSwift,
    is_common: s.isCommon,
    // 巧变范围（null = 非巧变技能；引擎据此变形为范围内随机技能，能耗-1）
    qiao_bian_scope: s.qiaoBianScope,
    // 技能自带冷却（面板回合数；0 = 无；2026-09-25 新增，现状仅「入梦」）
    self_cooldown: s.selfCooldown,
  };
}

/** 形态 + 性格 + 个体值 + 血脉 + 槽位技能 + 咕噜球 → WASM 快照精灵 */
export function toWasmPetForm(
  form: PetFormEntry,
  natureName: string | null,
  skills: Map<number, SkillEntry>,
  ivs?: SlotIvs,
  bloodline?: string | null,
  selectedSkillIds?: number[],
  ballType?: string | null,
  /** 家族全形态（退化链构建源；缺省 = 不构建退化链，引擎按无链处理） */
  familyForms?: PetFormEntry[],
  /**
   * 技能面可信度（ADR-263）：`'assumed'` = 图鉴学习面 / PVP 使用率 / 默认配装推测面
   * （军师硬闸停发）；缺省 = `carried`（协议携带面 / 代入配置 / 用户既定配置）。
   */
  skillFaceSource?: 'carried' | 'assumed',
  /**
   * 血脉缺省兜底（2026-11-20 用户口径「游戏不存在无血脉」）：缺省 true 时未设置血脉
   * 默认取形态首个系别——只适用于「用户阵容 → 引擎快照」链。敌方/观测快照必须传 false：
   * 其 None 是「未知」，不得伪装成已知本系血脉（L1-019；ADR-313 D5 禁止协议 f47 注入）。
   */
  fillDefaultBloodline = true,
) {
  const ivStats = slotIvsToStats(ivs);
  const st = calculatePetStats(form.baseStats, ivStats, parseNatureModifier(natureName)) as Stats;
  const effectiveBloodline =
    bloodline || (fillDefaultBloodline && form.primaryType ? `type:${form.primaryType}` : null);
  const blood = slotBloodlineToWasm(effectiveBloodline);
  // 首领形态按来源形态对齐（variant 家族：千棘盔 3332→196、3477→5029 同家族两个
  // 首领形态共用特性名，引擎按特性名/顺序匹配时会取首项）。稳定排序把
  // `evolvesFromId === form.formId` 的条目放前，`leader_forms` / `leader_form_infos`
  // 保持同一顺序供引擎匹配（ADR-484）。
  const leaderForms = [...(form.leaderForms ?? [])].sort((a, b) => {
    const am = a.evolvesFromId === form.formId ? 0 : 1;
    const bm = b.evolvesFromId === form.formId ? 0 : 1;
    return am - bm;
  });
  // 技能：优先使用槽位配置技能（有序保留用户选择）；空配置 → 引擎撞击兜底
  const pickedSkillIds = selectedSkillIds && selectedSkillIds.length > 0 ? selectedSkillIds : [];
  // 技能判定字段（2026-09-21 补齐）：引擎机制（蓄力 / 连击 / 打断 / 迸发 / 应对）
  // 全部由这组字段驱动，此前未上报 ⇒ 引擎按 `SnapSkill` 默认值（全 false）结算，
  // 用户可见症状 = 蓄力技能一回合直接释放。契约与在线对战 `ServerSkillSpec` 同名字段一致。
  const toSnapSkill = skillEntryToSnapSkill;
  const petSkills = pickedSkillIds
    .map((sid) => skills.get(sid))
    .filter((s): s is SkillEntry => Boolean(s))
    .map(toSnapSkill);
  // B3（2026-10-27 · 审计 B3-1）：可学习技能池（夺目授予候选）——此前 wasm 快照无
  // skill_pool ⇒ 引擎池=携带 4 技，候选恒空（「进化后没有额外 3 技能」Web/Windows 根因）。
  // ★ ADR-439 D3（2026-12-01）：`pets.json` 学习面 89.8% 形态整表重复（同一 skill link ×2）
  // ⇒ 池内按 skill id 唯一化（否则引擎候选池与技能面出现同名重复）。
  const skillPool = (() => {
    const seen = new Set<number>();
    const out: SkillEntry[] = [];
    for (const link of form.skills ?? []) {
      if (seen.has(link.skillId)) continue;
      seen.add(link.skillId);
      const s = skills.get(link.skillId);
      if (s) out.push(s);
    }
    return out.map(toSnapSkill);
  })();
  return {
    name: form.petName,
    types: [form.primaryType, form.secondaryType].filter((t): t is string => Boolean(t)),
    // 等级口径统一 60（2026-10-25 公式 v2 拍板）：真实 PVP 平衡 = 60 级，本地
    // 对战模拟与真实游戏同口径（旧 100 使伤害等级系数虚高 ~49%）
    level: 60,
    trait_name: form.trait?.name ?? null,
    // canonical trait_uid（ADR-262/301）：同名不同效果特性（「游戏的本质」1~6/1~20）
    // 的权威判别键透传引擎；旧数据包缺失 → null（引擎按形态名兜底）。
    trait_uid: form.trait?.traitUid ?? null,
    nature_name: natureName ?? null,
    bloodline_element: blood.bloodline_element,
    bloodline_type: blood.bloodline_type,
    // 跨端归一：Android 旧数据 PascalCase → canonical key；未知值原样（引擎按 None 兜底）。
    ball_type: normalizeBallTypeKey(ballType),
    // 体重（kg，区间中值）：体重挡位技能数据源（审计 P1 管线）
    weight: formWeightKg(form),
    // 正向进化目标形态（腾挪/保卫/好象坏象；家族链下一阶非首领形态）
    evolution_form: familyForms && familyForms.length > 0
      ? buildEvolutionForm(familyForms, form)
      : null,
    // 分支进化（进化方向弹窗依赖）：家族级推导值透传 WASM SnapPet，
    // 引擎据此在进化之力时暂停等待玩家选择方向；退化链数据缺失时为空列表走默认进化。
    has_branch_evolution: form.hasBranchEvolution ?? false,
    leader_forms: leaderForms.map((f) => f.name),
    // 分支进化首领形态完整信息（进化方向弹窗卡片：形态名 + 特性名 + 属性标签，
    // 对齐 Flutter DevolutionStage；退化链数据缺失时为空，引擎兜底 leader_forms 名称）
    leader_form_infos: leaderForms.map((f) => ({
      name: f.name,
      trait_name: f.traitName,
      types: f.types,
      // ADR-484：首领形态种族值（引擎首领化时保留同个体/性格重算面板用）。
      base_stats: {
        hp: f.baseStats.hp,
        attack: f.baseStats.attack,
        magic_attack: f.baseStats.magicAttack,
        defense: f.baseStats.defense,
        magic_defense: f.baseStats.magicDefense,
        speed: f.baseStats.speed,
      },
    })),
    // 退化链（DBT-ENGINE-008 退化链专项）：家族形态构建；缺省 = 无链（进化/退化不触发）
    ...(familyForms && familyForms.length > 0
      ? (() => {
          const built = buildDevolutionChain(familyForms, form);
          return built
            ? { devolution_chain: built.chain, initial_evolution_index: built.initialIndex }
            : {};
        })()
      : {}),
    hp: st.hp,
    attack: st.attack,
    magic_attack: st.magicAttack,
    defense: st.defense,
    magic_defense: st.magicDefense,
    speed: st.speed,
    // 种族值（2026-10-13 补发射——wasm/TS 方言此前从未发过此字段，恒 None ⇒
    // spec.base_stats 全 0 ⇒ 伤害预估 IV×性格枚举恒降级单值（min=max=most）、
    // 信念 extremes 恒 null（敌方配置显「血量100%人工」总根因；ffi 方言一直有发）。
    base_stats: {
      hp: form.baseStats.hp,
      attack: form.baseStats.attack,
      magic_attack: form.baseStats.magicAttack,
      defense: form.baseStats.defense,
      magic_defense: form.baseStats.magicDefense,
      speed: form.baseStats.speed,
    },
    // 公式个体（0~60，ADR-383）：等级变化时引擎据此 + 种族值 + 性格全量重算六维。
    // 未给槽位 = `slotIvsToStats` 的满个体兜底，与上面 st 面板同口径。
    ivs: {
      hp: ivStats.hp,
      attack: ivStats.attack,
      magic_attack: ivStats.magicAttack,
      defense: ivStats.defense,
      magic_defense: ivStats.magicDefense,
      speed: ivStats.speed,
    },
    skills: petSkills.length > 0
      ? petSkills
      : [{ name: '撞击', power: 40, type: 'normal', category: 'physical', priority: 0, energy_cost: 2 }],
    // ADR-263：可信度**只按调用方声明**，不在此处推断——共享构建器被自助对战/伤害
    // 计算等非军师场景复用，按「技能为空」自动判 assumed 会误伤它们（如进化形态替换
    // 的 upsert 本就不带技能）。军师播种链在自己的调用点显式声明。
    ...(skillFaceSource === 'assumed' ? { skill_face_source: 'assumed' as const } : {}),
    // B3：池非空才发送（空数组在 Rust 端 Some(空) 会把回退语义顶掉——SnapPet.skill_pool
    // 是 Option，None 才回退携带技）。
    ...(skillPool.length > 0 ? { skill_pool: skillPool } : {}),
  };
}
